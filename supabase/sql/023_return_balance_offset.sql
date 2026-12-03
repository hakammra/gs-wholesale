-- Run after 020 and 022 in Wholesale Supabase. No cash refund/payment is made.
begin;
alter table public.sales_documents
  add column if not exists return_offset_amount numeric(12,2) not null default 0,
  add column if not exists return_credit_added numeric(12,2) not null default 0,
  add column if not exists return_credit_applied numeric(12,2) not null default 0;
create table if not exists public.wholesale_return_balance_allocations (
  exchange_id uuid not null references public.wholesale_pos_exchanges(id),
  invoice_id uuid not null references public.sales_documents(id) on delete restrict,
  amount numeric(12,2) not null check(amount>0),
  created_txid bigint not null default txid_current(),
  reversing_txid bigint,
  primary key(exchange_id,invoice_id)
);
alter table public.wholesale_return_balance_allocations enable row level security;
revoke all on public.wholesale_return_balance_allocations from public,anon,authenticated;

create or replace function public.wholesale_offset_write_allowed_v23(p_invoice_id uuid)
returns boolean language sql security definer set search_path=public,pg_temp as $$
  select public.is_wholesale_admin() and exists(select 1 from public.wholesale_return_balance_allocations a
    where a.invoice_id=p_invoice_id and (a.created_txid=txid_current() or a.reversing_txid=txid_current()));
$$;

create or replace function public.apply_wholesale_offset_v23(p_exchange_id uuid,p_invoice_id uuid,p_amount numeric)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare bill public.sales_documents%rowtype; target public.sales_documents%rowtype;
  remaining numeric:=p_amount; applied numeric; receivable numeric; credit numeric;
begin
  if not public.is_wholesale_admin() or p_amount<=0 then raise exception 'Invalid return offset'; end if;
  select * into bill from public.sales_documents d where d.id=p_invoice_id and d.wholesale_exchange_id=p_exchange_id;
  if not found then raise exception 'Offset sale not found'; end if;
  update public.sales_documents d set return_offset_amount=p_amount where d.id=p_invoice_id;
  for target in select d.* from public.sales_documents d where d.customer_id=bill.customer_id
    and d.id<>p_invoice_id and d.doc_type='sales_invoice' and d.status not in ('draft','cancelled') and d.balance_due>0
    order by d.doc_date,d.created_at,d.id for update
  loop
    exit when remaining<=0;
    applied:=least(remaining,target.balance_due);
    insert into public.wholesale_return_balance_allocations(exchange_id,invoice_id,amount) values(p_exchange_id,target.id,applied);
    update public.sales_documents d set paid_amount=d.paid_amount+applied,balance_due=d.balance_due-applied,
      return_credit_applied=d.return_credit_applied+applied,
      payment_status=case when d.balance_due-applied=0 then 'paid' else 'partially_paid' end,updated_at=now() where d.id=target.id;
    remaining:=remaining-applied;
  end loop;
  update public.sales_documents d set return_credit_added=remaining where d.id=p_invoice_id;
  select coalesce(sum(greatest(0,d.balance_due)),0) into receivable from public.sales_documents d
    where d.customer_id=bill.customer_id and d.doc_type='sales_invoice' and d.status not in ('draft','cancelled');
  update public.customers c set current_receivable=receivable,unallocated_credit=c.unallocated_credit+remaining,updated_at=now()
    where c.id=bill.customer_id returning c.unallocated_credit into credit;
  return jsonb_build_object('customer_receivable',receivable,'customer_credit',credit,'offset_applied',p_amount-remaining,'credit_added',remaining);
end;
$$;

create or replace function public.reverse_wholesale_offset_v23(p_invoice_id uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare bill public.sales_documents%rowtype; allocation record; restored numeric:=0;
begin
  if not public.is_wholesale_admin() then raise exception 'Administrator PIN required'; end if;
  select * into bill from public.sales_documents d where d.id=p_invoice_id for update;
  if bill.return_offset_amount<=0 then raise exception 'This sale is not a balance offset'; end if;
  if (select c.unallocated_credit from public.customers c where c.id=bill.customer_id)<bill.return_credit_added then
    raise exception 'The customer credit from this return has already been used. Reverse that use before deleting the return';
  end if;
  for allocation in select a.* from public.wholesale_return_balance_allocations a
    where a.exchange_id=bill.wholesale_exchange_id order by a.invoice_id for update
  loop
    perform 1 from public.sales_documents d where d.id=allocation.invoice_id and d.paid_amount>=allocation.amount
      and d.return_credit_applied>=allocation.amount for update;
    if not found then raise exception 'A credited invoice has changed; the offset cannot be reversed safely'; end if;
    update public.wholesale_return_balance_allocations a set reversing_txid=txid_current()
      where a.exchange_id=allocation.exchange_id and a.invoice_id=allocation.invoice_id;
    update public.sales_documents d set paid_amount=d.paid_amount-allocation.amount,balance_due=d.balance_due+allocation.amount,
      return_credit_applied=d.return_credit_applied-allocation.amount,
      payment_status=case when d.paid_amount-allocation.amount>0 then 'partially_paid' else 'unpaid' end,updated_at=now()
      where d.id=allocation.invoice_id;
    restored:=restored+allocation.amount;
  end loop;
  if restored+bill.return_credit_added<>bill.return_offset_amount then raise exception 'Offset allocations do not match the return'; end if;
  update public.customers c set current_receivable=c.current_receivable+restored,
    unallocated_credit=c.unallocated_credit-bill.return_credit_added,updated_at=now() where c.id=bill.customer_id;
  delete from public.wholesale_return_balance_allocations a where a.exchange_id=bill.wholesale_exchange_id;
end;
$$;

-- Preserve the already tested posting/deletion engines as separate versioned
-- Offset RPCs. Only these explicit, asserted clauses differ; the normal v20
-- posting and v22 deletion functions remain unchanged. Fail safely if a site's
-- base definitions differ instead of silently weakening unknown code.
do $$
declare definition text; old_text text[]; new_text text[]; i integer;
begin
  definition:=replace(pg_get_functiondef('public.wholesale_post_exchange_v20(uuid,jsonb)'::regprocedure),E'\r\n',E'\n');
  old_text:=array[
    'FUNCTION public.wholesale_post_exchange_v20(',
    'jsonb_array_length(return_lines)=0 or jsonb_array_length(sale_lines)=0',
    'if discount>subtotal or net_total<0 then',
    'if allocated<>net_total then',
    'due:=net_total-received;',
    'sale_total,return_total+received,due,due>0,',
    'select to_jsonb(d)||jsonb_build_object(''items'',',
    'result:=jsonb_build_object(''invoice'',invoice,''customer_receivable'',receivable,''net_total'',net_total);'
  ];
  new_text:=array[
    'FUNCTION public.wholesale_post_offset_v23(',
    'jsonb_array_length(return_lines)=0',
    'if discount>subtotal or net_total>=0 then',
    'if allocated<>0 or jsonb_array_length(p_request->''payments'')<>0 then',
    'due:=0;',
    'sale_total,sale_total,due,false,',
    'result:=public.apply_wholesale_offset_v23(p_exchange_id,invoice_id,-net_total); receivable:=(result->>''customer_receivable'')::numeric; select to_jsonb(d)||jsonb_build_object(''items'',',
    'result:=result||jsonb_build_object(''invoice'',invoice,''customer_receivable'',receivable,''net_total'',net_total);'
  ];
  for i in 1..array_length(old_text,1) loop
    if position(old_text[i] in definition)=0 then raise exception 'Unexpected v20 definition at clause %. No changes applied',i; end if;
    definition:=replace(definition,old_text[i],new_text[i]);
  end loop;
  definition:=replace(definition,'Add replacements until the bill total is zero or more. Cash refunds are not supported.','Offset is available only when returns exceed the new items; cash refunds are not supported.');
  execute definition;

  definition:=replace(pg_get_functiondef('public.wholesale_delete_exchange_v22(uuid)'::regprocedure),E'\r\n',E'\n');
  old_text:=array[
    'FUNCTION public.wholesale_delete_exchange_v22(',
    'if original_paid<>current_paid or invoice.paid_amount<>credit_total+expected_paid',
    'or invoice.balance_due<>invoice.grand_total-credit_total-expected_paid then',
    'update public.customers c set current_receivable=c.current_receivable-invoice.balance_due,updated_at=now()',
    '''customer_id'',customer_id,''customer_receivable'',receivable,'
  ];
  new_text:=array[
    'FUNCTION public.wholesale_delete_offset_v23(',
    'if invoice.return_offset_amount<=0 or original_paid<>0 or current_paid<>0 or invoice.paid_amount<>invoice.grand_total',
    'or invoice.balance_due<>0 then',
    'perform public.reverse_wholesale_offset_v23(invoice.id); update public.customers c set current_receivable=c.current_receivable-invoice.balance_due,updated_at=now()',
    '''customer_id'',customer_id,''customer_receivable'',receivable,''customer_credit'',(select c.unallocated_credit from public.customers c where c.id=customer_id),'
  ];
  for i in 1..array_length(old_text,1) loop
    if position(old_text[i] in definition)=0 then raise exception 'Unexpected v22 definition at clause %. No changes applied',i; end if;
    definition:=replace(definition,old_text[i],new_text[i]);
  end loop;
  -- Idempotent-delete replies must reflect the current customer credit too.
  definition:=replace(definition,'''already_deleted'',true,','''already_deleted'',true,''customer_credit'',(select c.unallocated_credit from public.customers c where c.id=(result->>''customer_id'')::uuid),');
  execute definition;
end;
$$;

-- Protect invoices whose balance contains an offset. Only the allocation RPC
-- can change that marker, but later ordinary cash settlements remain allowed.
create or replace function public.guard_wholesale_exchange_history_v20()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare protected boolean; ignored text[]:=array['paid_amount','balance_due','payment_status','receivable_posted','updated_at','status'];
begin
  if tg_op='DELETE' and public.wholesale_exchange_delete_allowed_v22(old.wholesale_exchange_id) then return old; end if;
  if tg_op='UPDATE' and new.return_credit_applied is distinct from old.return_credit_applied then
    if not public.wholesale_offset_write_allowed_v23(old.id) then raise exception 'Return credit allocations can only be changed through the Offset workflow'; end if;
    ignored:=ignored||'return_credit_applied'::text;
  end if;
  select old.return_credit_applied>0 or exists(select 1 from public.wholesale_pos_exchanges t where t.id=old.wholesale_exchange_id and t.response is not null)
    or exists(select 1 from public.sales_documents cn where cn.original_invoice_id=old.id and cn.doc_type='credit_note' and cn.status<>'cancelled') into protected;
  if protected then
    if tg_op='DELETE' then raise exception 'Delete the linked return/offset sale first'; end if;
    if new.status is distinct from old.status and new.status not in ('confirmed','completed','paid','partially_paid') then raise exception 'Documents linked to returns cannot be cancelled'; end if;
    if (to_jsonb(new)-ignored) is distinct from (to_jsonb(old)-ignored) then raise exception 'Documents linked to returns cannot be edited; only payments can be settled'; end if;
  end if;
  if tg_op='DELETE' then return old; end if; return new;
end;
$$;
-- Add the same protection to item writes without changing the v22 delete bypass.
do $$
declare definition text; needle text:='exists(select 1 from public.wholesale_pos_exchanges t where t.id=d.wholesale_exchange_id and t.response is not null)';
begin
  definition:=pg_get_functiondef('public.guard_wholesale_exchange_items_v20()'::regprocedure);
  if position(needle in definition)=0 then raise exception 'Unexpected exchange item guard. No changes applied'; end if;
  if position('d.return_credit_applied>0 or '||needle in definition)=0 then
    definition:=replace(definition,needle,'d.return_credit_applied>0 or '||needle);
  end if;
  execute definition;
end;
$$;

revoke all on function public.wholesale_offset_write_allowed_v23(uuid) from public,anon,authenticated;
revoke all on function public.apply_wholesale_offset_v23(uuid,uuid,numeric) from public,anon,authenticated;
revoke all on function public.reverse_wholesale_offset_v23(uuid) from public,anon,authenticated;
revoke all on function public.wholesale_post_offset_v23(uuid,jsonb) from public,anon;
revoke all on function public.wholesale_delete_offset_v23(uuid) from public,anon;
grant execute on function public.wholesale_post_offset_v23(uuid,jsonb) to authenticated;
grant execute on function public.wholesale_delete_offset_v23(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
