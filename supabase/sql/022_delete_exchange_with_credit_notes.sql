-- Run after 020_wholesale_pos_exchanges.sql in Wholesale Supabase.
-- Delete only an exchange's new sale and its own automatic credit notes.
-- Original invoices, unrelated payments and subsequent returns are retained.
begin;

alter table public.wholesale_pos_exchanges
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_invoice_id uuid,
  add column if not exists deletion_result jsonb,
  add column if not exists delete_txid bigint;
create unique index if not exists wholesale_exchange_deleted_invoice_idx
  on public.wholesale_pos_exchanges(deleted_invoice_id) where deleted_invoice_id is not null;

-- Only the deletion RPC can write this private row. Checking its transaction
-- ID lets triggers admit this one coordinated deletion without a public bypass
-- flag or disabling triggers/RLS for other documents or concurrent sessions.
create or replace function public.wholesale_exchange_delete_allowed_v22(p_exchange_id uuid)
returns boolean language sql security definer set search_path = public, pg_temp as $$
  select public.is_wholesale_admin() and exists(
    select 1 from public.wholesale_pos_exchanges t where t.id=p_exchange_id
      and t.deleted_at is null and t.delete_txid=txid_current()
  );
$$;

create or replace function public.guard_wholesale_exchange_history_v20()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare protected boolean;
begin
  if tg_op='DELETE' and public.wholesale_exchange_delete_allowed_v22(old.wholesale_exchange_id) then return old; end if;
  select exists(select 1 from public.wholesale_pos_exchanges t where t.id=old.wholesale_exchange_id and t.response is not null)
    or exists(select 1 from public.sales_documents cn where cn.original_invoice_id=old.id and cn.doc_type='credit_note' and cn.status<>'cancelled')
    into protected;
  if protected then
    if tg_op='DELETE' then raise exception 'Use Delete Sale & Credit Notes on the exchange invoice; linked records cannot be deleted independently'; end if;
    if new.status is distinct from old.status and new.status not in ('confirmed','completed','paid','partially_paid') then
      raise exception 'Documents linked to returns cannot be cancelled';
    end if;
    if (to_jsonb(new)-array['paid_amount','balance_due','payment_status','receivable_posted','updated_at','status'])
      is distinct from (to_jsonb(old)-array['paid_amount','balance_due','payment_status','receivable_posted','updated_at','status']) then
      raise exception 'Documents linked to returns cannot be edited; only payments can be settled';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;

create or replace function public.guard_wholesale_exchange_items_v20()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare document_id uuid;
begin
  if tg_op='INSERT' then document_id:=new.sales_document_id; else document_id:=old.sales_document_id; end if;
  if tg_op='DELETE' and exists(select 1 from public.sales_documents d where d.id=document_id
    and public.wholesale_exchange_delete_allowed_v22(d.wholesale_exchange_id)) then return old; end if;
  if exists(select 1 from public.sales_documents d where d.id=document_id and (
    exists(select 1 from public.wholesale_pos_exchanges t where t.id=d.wholesale_exchange_id and t.response is not null)
    or exists(select 1 from public.sales_documents cn where cn.original_invoice_id=d.id and cn.doc_type='credit_note' and cn.status<>'cancelled')
  )) or (tg_op='UPDATE' and new.sales_document_id is distinct from old.sales_document_id and exists(
    select 1 from public.sales_documents d where d.id=new.sales_document_id and d.wholesale_exchange_id is not null
  )) then raise exception 'Invoice items linked to returns cannot be changed'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;

-- Keep the original idempotency key as a tombstone so an offline retry cannot
-- silently recreate the sale or return its now-deleted cached invoice.
create or replace function public.guard_deleted_wholesale_exchange_v22()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare was_deleted boolean;
begin
  -- Wait for an in-progress deletion before deciding whether a post retry is
  -- valid; an unlocked pre-insert check could otherwise see the old live row.
  select t.deleted_at is not null into was_deleted from public.wholesale_pos_exchanges t where t.id=new.id for update;
  if coalesce(was_deleted,false) then
    raise exception 'This exchange was deleted. Start a new bill instead of retrying it';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_deleted_wholesale_exchange on public.wholesale_pos_exchanges;
create trigger guard_deleted_wholesale_exchange before insert on public.wholesale_pos_exchanges
  for each row execute function public.guard_deleted_wholesale_exchange_v22();

create or replace function public.wholesale_delete_exchange_v22(p_invoice_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  exchange_row public.wholesale_pos_exchanges%rowtype;
  invoice public.sales_documents%rowtype;
  stock public.stock_balances%rowtype;
  inventory record;
  bank_delta record;
  doc_id uuid; customer_id uuid; ids uuid[]; affected_products uuid[]; credit_count integer;
  original_paid numeric; current_paid numeric; expected_paid numeric; credit_total numeric;
  next_qty numeric; next_damaged numeric; next_value numeric; next_cost numeric;
  receivable numeric; result jsonb;
begin
  if not public.is_wholesale_admin() then raise exception 'Administrator PIN required'; end if;
  select * into exchange_row from public.wholesale_pos_exchanges t
    where t.invoice_id=p_invoice_id or t.deleted_invoice_id=p_invoice_id for update;
  if not found then raise exception 'This is not an exchange sale. Select the sales invoice containing the returned items, not its original invoice or a credit note'; end if;
  if exchange_row.deleted_at is not null then
    result:=exchange_row.deletion_result;
    -- A repeated delete must not send stale inventory/balances to the client.
    return result||jsonb_build_object('already_deleted',true,
      'customer_receivable',(select c.current_receivable from public.customers c where c.id=(result->>'customer_id')::uuid),
      'stock_balances',(select jsonb_agg(to_jsonb(s)) from public.stock_balances s where s.product_id in(
        select (b->>'product_id')::uuid from jsonb_array_elements(result->'stock_balances') b)),
      'products',(select jsonb_agg(jsonb_build_object('id',p.id,'weighted_cost_lkr',p.weighted_cost_lkr))
        from public.products p where p.id in(select (b->>'id')::uuid from jsonb_array_elements(result->'products') b)));
  end if;
  customer_id:=(exchange_row.request->>'customer_id')::uuid;
  perform 1 from public.customers c where c.id=customer_id for update;
  if not found then raise exception 'Exchange customer was not found'; end if;

  for doc_id in select d.id from public.sales_documents d
    where d.wholesale_exchange_id=exchange_row.id or d.id in (
      select cn.original_invoice_id from public.sales_documents cn where cn.wholesale_exchange_id=exchange_row.id
    ) order by d.id
  loop perform 1 from public.sales_documents d where d.id=doc_id for update; end loop;
  select * into invoice from public.sales_documents d where d.id=p_invoice_id;
  if not found or invoice.doc_type<>'sales_invoice' or invoice.wholesale_exchange_id is distinct from exchange_row.id
    or invoice.customer_id is distinct from customer_id then raise exception 'The linked exchange sale is inconsistent; no records were removed'; end if;

  select array_agg(d.id),count(*) filter(where d.doc_type='credit_note'),
    coalesce(-sum(d.grand_total) filter(where d.doc_type='credit_note'),0)
    into ids,credit_count,credit_total from public.sales_documents d where d.wholesale_exchange_id=exchange_row.id;
  if credit_count=0 or credit_total<>invoice.exchange_return_total then
    raise exception 'Linked credit notes do not match the sale. No records were removed';
  end if;
  if exists(select 1 from public.sales_documents d where d.original_invoice_id=any(ids) and not(d.id=any(ids)))
    or exists(select 1 from public.sales_document_items r join public.sales_document_items s on s.id=r.original_item_id
      where s.sales_document_id=any(ids) and not(r.sales_document_id=any(ids))) then
    raise exception 'This exchange sale has a later return or linked document. Delete the newer exchange first';
  end if;
  if exists(select 1 from public.payment_allocations a where a.sales_document_id=any(ids)
    or a.payment_id in(select p.id from public.payments p where p.sales_doc_id=any(ids))) then
    raise exception 'This exchange has later payment allocations. Reverse those settlements before deleting it';
  end if;

  perform 1 from public.payments p where p.sales_doc_id=any(ids) for update;
  perform 1 from public.cheque_register c where c.sales_document_id=any(ids)
    or c.payment_id in(select p.id from public.payments p where p.sales_doc_id=any(ids)) for update;
  if exists(select 1 from public.payments p where p.sales_doc_id=any(ids) and (
    p.sales_doc_id<>invoice.id or p.payment_type<>'sales_receipt' or p.party_id is distinct from customer_id
    or coalesce(p.source_key,'') not like 'exchange:'||exchange_row.id::text||':%'
  )) then raise exception 'This exchange has additional linked payments. Reverse those payments first'; end if;
  if exists(select 1 from public.cheque_register c where c.sales_document_id=any(ids) and (
    c.payment_id is null or c.payment_id not in(select p.id from public.payments p where p.sales_doc_id=invoice.id)
    or c.direction<>'received' or c.replacement_cheque_id is not null or c.status in ('replaced','cancelled')
  )) then raise exception 'This exchange has changed or replacement cheques. Resolve them before deleting it'; end if;
  if exists(select 1 from public.payments p left join public.cheque_register c on c.id=p.cheque_id
    where p.sales_doc_id=invoice.id and p.payment_method='cheque' and (
      c.id is null or c.sales_document_id is distinct from invoice.id or c.payment_id is distinct from p.id
      or c.amount<>p.amount or c.replacement_cheque_id is not null or c.status in ('replaced','cancelled')
    )) then raise exception 'The exchange cheque link has changed. Resolve it before deleting the sale'; end if;
  select coalesce(sum((p->>'amount')::numeric),0) into original_paid
    from jsonb_array_elements(exchange_row.request->'payments') p where p->>'method' not in ('credit','cod');
  select coalesce(sum(p.amount),0),coalesce(sum(case when c.status='returned' then 0 else p.amount end),0)
    into current_paid,expected_paid from public.payments p left join public.cheque_register c on c.id=p.cheque_id
    where p.sales_doc_id=invoice.id;
  if original_paid<>current_paid or invoice.paid_amount<>credit_total+expected_paid
    or invoice.balance_due<>invoice.grand_total-credit_total-expected_paid then
    raise exception 'This exchange has later settlements or changed payments. Reverse those changes before deleting it';
  end if;
  if (select c.current_receivable from public.customers c where c.id=customer_id)<invoice.balance_due then
    raise exception 'Customer balance no longer matches this exchange. No records were removed';
  end if;

  -- Undo the outgoing sale at its recorded cost, and remove returned inventory
  -- at its ORIGINAL cost. This preserves later purchases/current stock value.
  select array_agg(distinct i.product_id) into affected_products from public.sales_document_items i where i.sales_document_id=any(ids);
  for inventory in
    select i.product_id,
      sum(case when d.id=invoice.id then i.base_qty
        when coalesce(i.notes,'')='Damaged return' then 0 else -i.base_qty end) as on_hand_delta,
      sum(case when d.id=invoice.id and coalesce(i.notes,'') ilike '%Warranty Replacement%' then -i.base_qty
        when d.doc_type='credit_note' and coalesce(i.notes,'')='Damaged return' then -i.base_qty else 0 end) as damaged_delta,
      sum(case when d.id=invoice.id then i.base_qty*i.unit_cost_snapshot
        when coalesce(i.notes,'')='Damaged return' then 0 else -i.base_qty*i.unit_cost_snapshot end) as value_delta
    from public.sales_document_items i join public.sales_documents d on d.id=i.sales_document_id
    where d.id=any(ids) group by i.product_id order by i.product_id
  loop
    perform 1 from public.products p where p.id=inventory.product_id for update;
    select * into stock from public.stock_balances s where s.product_id=inventory.product_id for update;
    if not found then raise exception 'Inventory balance is missing. No records were removed'; end if;
    next_qty:=stock.qty_on_hand+inventory.on_hand_delta;
    next_damaged:=stock.qty_damaged+inventory.damaged_delta;
    if next_qty<stock.qty_reserved or next_damaged<0 then
      raise exception 'Returned stock has since been sold, reserved or moved. Restore enough sellable/damaged stock before deleting this exchange';
    end if;
    select stock.qty_on_hand*p.weighted_cost_lkr+inventory.value_delta,p.weighted_cost_lkr into next_value,next_cost
      from public.products p where p.id=inventory.product_id;
    if next_value < -0.01 or (next_qty=0 and abs(next_value)>0.01) then
      raise exception 'Later inventory cost changes prevent a safe reversal. Reverse the newer stock transactions first';
    end if;
    if next_qty>0 then next_cost:=greatest(0,next_value)/next_qty; end if;
    update public.stock_balances s set qty_on_hand=next_qty,qty_available=greatest(0,next_qty-s.qty_reserved),
      qty_damaged=next_damaged,updated_at=now() where s.product_id=inventory.product_id;
    update public.products p set weighted_cost_lkr=next_cost,updated_at=now() where p.id=inventory.product_id;
  end loop;

  for bank_delta in select bank_id,sum(amount) amount from (
    select case when p.payment_method='cheque' then c.deposit_bank_account_id else p.bank_account_id end bank_id,p.amount
    from public.payments p left join public.cheque_register c on c.id=p.cheque_id
    where p.sales_doc_id=invoice.id and (p.payment_method<>'cheque' or c.status='cleared')
  ) paid where bank_id is not null group by bank_id order by bank_id
  loop
    update public.bank_accounts b set current_balance=b.current_balance-bank_delta.amount,updated_at=now() where b.id=bank_delta.bank_id;
  end loop;
  update public.customers c set current_receivable=c.current_receivable-invoice.balance_due,updated_at=now()
    where c.id=customer_id returning c.current_receivable into receivable;
  update public.wholesale_pos_exchanges t set delete_txid=txid_current(),invoice_id=null where t.id=exchange_row.id;
  delete from public.cheque_register c where c.sales_document_id=any(ids)
    or c.payment_id in(select p.id from public.payments p where p.sales_doc_id=any(ids));
  delete from public.payments p where p.sales_doc_id=any(ids);
  delete from public.stock_movements m where m.reference_doc_id=any(ids) and m.reference_doc_type='sales_documents';
  -- Remove credit notes first; their original-item FKs may point at the sale.
  delete from public.sales_document_items i where i.sales_document_id=any(ids);
  delete from public.sales_documents d where d.wholesale_exchange_id=exchange_row.id and d.doc_type='credit_note';
  delete from public.sales_documents d where d.id=invoice.id;
  result:=jsonb_build_object('deleted',true,'invoice_id',invoice.id,'invoice_no',invoice.doc_no,
    'deleted_document_ids',to_jsonb(ids),'credit_notes_deleted',credit_count,'customer_id',customer_id,'customer_receivable',receivable,
    'stock_balances',(select jsonb_agg(to_jsonb(s)) from public.stock_balances s where s.product_id=any(affected_products)),
    'products',(select jsonb_agg(jsonb_build_object('id',p.id,'weighted_cost_lkr',p.weighted_cost_lkr))
      from public.products p where p.id=any(affected_products)));
  update public.wholesale_pos_exchanges t set deleted_at=now(),deleted_invoice_id=invoice.id,
    deletion_result=result,delete_txid=null where t.id=exchange_row.id;
  insert into public.audit_log(action,entity_type,entity_id,details,created_by)
    values('delete_exchange_with_credit_notes','sales_documents',invoice.id,result,public.current_wholesale_staff_id()::text);
  return result;
end;
$$;

revoke all on function public.wholesale_exchange_delete_allowed_v22(uuid) from public,anon,authenticated;
revoke all on function public.guard_deleted_wholesale_exchange_v22() from public,anon,authenticated;
revoke all on function public.wholesale_delete_exchange_v22(uuid) from public,anon;
grant execute on function public.wholesale_delete_exchange_v22(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
