-- Customer returns in the Wholesale POS. Run after the existing migrations.
-- No cash refunds: the replacement sale must cover all returned value.
-- New-sale invoices remain gross sales; linked credit notes reverse original
-- sales/COGS. Only additional cash/bank/cheque is posted to cashflow.
begin;

alter table public.sales_documents
  add column if not exists wholesale_exchange_id uuid,
  add column if not exists exchange_return_total numeric(12,2) not null default 0,
  add column if not exists exchange_returns jsonb not null default '[]'::jsonb;

create table if not exists public.wholesale_pos_exchanges (
  id uuid primary key,
  request jsonb not null,
  invoice_id uuid references public.sales_documents(id) on delete restrict,
  response jsonb,
  created_at timestamptz not null default now()
);
alter table public.wholesale_pos_exchanges enable row level security;
revoke all on public.wholesale_pos_exchanges from public, anon, authenticated;
grant select on public.wholesale_pos_exchanges to authenticated;
drop policy if exists wholesale_exchange_read on public.wholesale_pos_exchanges;
create policy wholesale_exchange_read on public.wholesale_pos_exchanges for select to authenticated
  using (public.is_wholesale_staff());
create index if not exists sales_return_original_item_idx on public.sales_document_items(original_item_id)
  where original_item_id is not null;
create index if not exists sales_wholesale_exchange_idx on public.sales_documents(wholesale_exchange_id)
  where wholesale_exchange_id is not null;

create or replace function public.wholesale_return_candidates_v20(p_customer_id uuid, p_query text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare result jsonb;
begin
  if not public.is_wholesale_staff() then raise exception 'Staff PIN required'; end if;
  with candidates as (
    select i.id, d.id as invoice_id, d.doc_no, d.doc_date, d.customer_id,
      i.product_id, p.name as product_name, p.item_code, i.qty,
      round(i.line_total / nullif(i.qty,0) *
        case when d.subtotal > 0 then greatest(0, d.subtotal-d.doc_discount_total)/d.subtotal else 1 end, 2) as return_unit_price,
      i.unit_cost_snapshot,
      greatest(0, i.qty - coalesce((select sum(r.qty) from public.sales_document_items r
        join public.sales_documents cn on cn.id=r.sales_document_id
        where r.original_item_id=i.id and cn.doc_type='credit_note' and cn.status<>'cancelled'),0)) as remaining_qty,
      d.created_at
    from public.sales_documents d
    join public.sales_document_items i on i.sales_document_id=d.id
    join public.products p on p.id=i.product_id
    where d.customer_id=p_customer_id and d.doc_type='sales_invoice' and d.status not in ('draft','cancelled')
      and i.line_total>0 and coalesce(i.notes,'') not ilike '%Warranty Replacement%'
      and (trim(coalesce(p_query,''))='' or position(lower(trim(p_query)) in lower(d.doc_no||' '||p.name||' '||p.item_code))>0)
    order by d.created_at desc, d.id, i.id
  )
  select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at desc,c.invoice_id,c.id),'[]'::jsonb)
    into result from (select * from candidates where remaining_qty>0 limit 100) c;
  return result;
end;
$$;

create or replace function public.wholesale_post_exchange_v20(p_exchange_id uuid, p_request jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_variable
declare
  tx public.wholesale_pos_exchanges%rowtype;
  original public.sales_document_items%rowtype;
  original_doc public.sales_documents%rowtype;
  product public.products%rowtype;
  stock public.stock_balances%rowtype;
  customer_id uuid := (p_request->>'customer_id')::uuid;
  entry jsonb; line jsonb; tender jsonb;
  returned_before numeric; quantity numeric; price numeric; amount numeric; cost numeric;
  discount numeric := coalesce((p_request->>'discount')::numeric,0);
  subtotal numeric := 0; sale_total numeric; sale_cost numeric := 0;
  return_total numeric := 0; net_total numeric; allocated numeric := 0; received numeric := 0; due numeric;
  return_lines jsonb := '[]'::jsonb; sale_lines jsonb := '[]'::jsonb; display_returns jsonb := '[]'::jsonb;
  invoice_id uuid := gen_random_uuid(); invoice_no text;
  credit_id uuid; credit_no text; payment_id uuid; cheque_id uuid; details jsonb;
  actor text; result jsonb; invoice jsonb; receivable numeric; payment_index int := 0;
  product_id uuid; invoice_lock_id uuid;
begin
  if not public.is_wholesale_admin() then raise exception 'Administrator PIN required'; end if;
  if p_exchange_id is null or customer_id is null or jsonb_typeof(p_request->'items') is distinct from 'array'
    or jsonb_typeof(p_request->'payments') is distinct from 'array' then raise exception 'Invalid exchange request'; end if;
  if discount<0 or discount='NaN'::numeric then raise exception 'Invalid discount'; end if;
  actor:=public.current_wholesale_staff_id()::text;
  -- Serializes retries. Any later error rolls back this row AND all accounting.
  insert into public.wholesale_pos_exchanges(id,request) values(p_exchange_id,p_request) on conflict(id) do nothing;
  select * into tx from public.wholesale_pos_exchanges t where t.id=p_exchange_id for update;
  if tx.request<>p_request then raise exception 'This exchange was already submitted with different details. Refresh before retrying.'; end if;
  if tx.response is not null then return tx.response; end if;
  perform 1 from public.customers c where c.id=customer_id and c.is_active for update;
  if not found then raise exception 'Select an active customer'; end if;

  -- Lock source invoices in a stable order. Retail bridge returns lock these
  -- same invoices, so both paths observe each other's completed credit notes.
  for invoice_lock_id in select distinct i.sales_document_id from public.sales_document_items i
    join jsonb_array_elements(p_request->'items') e on i.id=(e->>'original_item_id')::uuid
    order by i.sales_document_id
  loop perform 1 from public.sales_documents d where d.id=invoice_lock_id for update; end loop;

  for entry in select value from jsonb_array_elements(p_request->'items') loop
    quantity:=(entry->>'qty')::numeric;
    if quantity is null or quantity<=0 or quantity>999999 or quantity='NaN'::numeric or quantity<>round(quantity,2) then raise exception 'Invalid item quantity'; end if;
    if entry ? 'original_item_id' then
      select * into original from public.sales_document_items i where i.id=(entry->>'original_item_id')::uuid for update;
      if not found then raise exception 'Original invoice item not found'; end if;
      select * into original_doc from public.sales_documents d where d.id=original.sales_document_id;
      if original_doc.customer_id is distinct from customer_id or original_doc.doc_type<>'sales_invoice'
        or original_doc.status in ('draft','cancelled') or original.product_id is null
        or original.line_total<=0 or coalesce(original.notes,'') ilike '%Warranty Replacement%' then
        raise exception 'This item cannot be returned for the selected customer';
      end if;
      select coalesce(sum(r.qty),0) into returned_before from public.sales_document_items r
        join public.sales_documents cn on cn.id=r.sales_document_id
        where r.original_item_id=original.id and cn.doc_type='credit_note' and cn.status<>'cancelled';
      returned_before:=returned_before+coalesce((select sum((r->>'qty')::numeric) from jsonb_array_elements(return_lines) r
        where r->>'original_item_id'=original.id::text),0);
      if returned_before+quantity>original.qty then raise exception 'Return quantity exceeds units still eligible on the original invoice'; end if;
      price:=round(original.line_total/original.qty * case when original_doc.subtotal>0
        then greatest(0,original_doc.subtotal-original_doc.doc_discount_total)/original_doc.subtotal else 1 end,2);
      amount:=round(quantity*price,2);
      cost:=round(quantity*original.unit_cost_snapshot,2);
      return_total:=return_total+amount;
      return_lines:=return_lines||jsonb_build_array(jsonb_build_object(
        'original_item_id',original.id,'original_invoice_id',original_doc.id,'original_invoice_no',original_doc.doc_no,
        'product_id',original.product_id,'qty',quantity,'unit_price',price,'line_total',amount,
        'unit_cost_snapshot',original.unit_cost_snapshot,'cost',cost,'damaged',coalesce((entry->>'damaged')::boolean,false)));
    else
      if (entry->>'product_id') is null then raise exception 'Select a product for every replacement'; end if;
      price:=(entry->>'unit_price')::numeric;
      amount:=coalesce((entry->>'discount')::numeric,0);
      if price is null or price<0 or price='NaN'::numeric or amount<0 or amount='NaN'::numeric or amount>quantity*price then raise exception 'Invalid replacement price or discount'; end if;
      if coalesce((entry->>'warranty')::boolean,false) then price:=0; amount:=0; end if;
      amount:=round(quantity*price-amount,2);
      subtotal:=subtotal+amount;
      sale_lines:=sale_lines||jsonb_build_array(entry||jsonb_build_object('qty',quantity,'unit_price',price,'line_total',amount));
    end if;
  end loop;
  if jsonb_array_length(return_lines)=0 or jsonb_array_length(sale_lines)=0 then raise exception 'Select returns and replacement items'; end if;
  sale_total:=round(subtotal-discount,2); net_total:=sale_total-return_total;
  if discount>subtotal or net_total<0 then raise exception 'Add replacements until the bill total is zero or more. Cash refunds are not supported.'; end if;
  for tender in select value from jsonb_array_elements(p_request->'payments') loop
    amount:=(tender->>'amount')::numeric;
    if amount is null or amount<0 or amount='NaN'::numeric or amount<>round(amount,2)
      or coalesce(tender->>'method','') not in ('cash','bank','cheque','credit','cod') then raise exception 'Invalid payment'; end if;
    allocated:=allocated+amount;
    if tender->>'method' not in ('credit','cod') then received:=received+amount; end if;
    if tender->>'method'='cheque' and amount>0 then
      details:=tender->'cheque_details';
      if nullif(trim(details->>'cheque_no'),'') is null or nullif(details->>'cheque_date','') is null
        or nullif(trim(details->>'bank_name'),'') is null then raise exception 'Cheque number, date and bank are required'; end if;
    end if;
  end loop;
  if allocated<>net_total then raise exception 'Payments must equal the net exchange total of %',net_total; end if;
  due:=net_total-received;

  -- Lock ALL affected inventory rows/products in stable order before adjustment.
  for product_id in select distinct (l->>'product_id')::uuid
    from jsonb_array_elements(return_lines||sale_lines) l order by 1
  loop
    perform 1 from public.products p where p.id=product_id for update;
    if not found then raise exception 'Product no longer exists'; end if;
    insert into public.stock_balances(product_id) values(product_id) on conflict do nothing;
    perform 1 from public.stock_balances s where s.product_id=product_id for update;
  end loop;

  invoice_no:=public.generate_document_number('INV');
  -- Create one linked credit note per return line; reports already understand
  -- credit notes and always use the original unit_cost_snapshot.
  for line in select value from jsonb_array_elements(return_lines) loop
    product_id:=(line->>'product_id')::uuid; quantity:=(line->>'qty')::numeric;
    amount:=(line->>'line_total')::numeric; cost:=(line->>'cost')::numeric;
    select * into product from public.products p where p.id=product_id;
    select * into stock from public.stock_balances s where s.product_id=product_id;
    credit_id:=gen_random_uuid(); credit_no:=public.generate_document_number('CN');
    insert into public.sales_documents(id,doc_type,doc_no,original_invoice_id,customer_id,doc_date,subtotal,grand_total,
      total_cost_snapshot,gross_profit,status,payment_status,wholesale_exchange_id,notes,created_by)
    values(credit_id,'credit_note',credit_no,(line->>'original_invoice_id')::uuid,customer_id,current_date,amount,-amount,
      -cost,cost-amount,'completed','paid',p_exchange_id,'Return credit applied to '||invoice_no,actor);
    insert into public.sales_document_items(sales_document_id,original_item_id,product_id,qty,base_qty,unit_price,line_total,
      unit_cost_snapshot,line_profit,notes)
    values(credit_id,(line->>'original_item_id')::uuid,product_id,quantity,quantity,(line->>'unit_price')::numeric,amount,
      (line->>'unit_cost_snapshot')::numeric, cost-amount,
      case when (line->>'damaged')::boolean then 'Damaged return' else 'Sellable return' end);
    if (line->>'damaged')::boolean then
      update public.stock_balances s set qty_damaged=s.qty_damaged+quantity,updated_at=now() where s.product_id=product_id;
    else
      -- Return the original inventory value, not today's cost, into WAC.
      update public.products p set weighted_cost_lkr=case when stock.qty_on_hand+quantity>0
        then (stock.qty_on_hand*p.weighted_cost_lkr+cost)/(stock.qty_on_hand+quantity) else p.weighted_cost_lkr end,
        updated_at=now() where p.id=product_id;
      update public.stock_balances s set qty_on_hand=s.qty_on_hand+quantity,
        qty_available=greatest(0,s.qty_on_hand+quantity-s.qty_reserved),updated_at=now() where s.product_id=product_id;
    end if;
    insert into public.stock_movements(product_id,movement_type,reference_doc_type,reference_doc_id,reference_doc_no,
      qty_change,unit_cost_snapshot,balance_after,notes,created_by)
    values(product_id,case when (line->>'damaged')::boolean then 'sales_return_damaged' else 'sales_return_sellable' end,
      'sales_documents',credit_id,credit_no,quantity,(line->>'unit_cost_snapshot')::numeric,
      case when (line->>'damaged')::boolean then stock.qty_damaged+quantity else stock.qty_on_hand+quantity end,
      'Exchange for '||invoice_no,actor);
    display_returns:=display_returns||jsonb_build_array(jsonb_build_object('product_id',product_id,
      'product_name',product.name,'item_code',product.item_code,'qty',-quantity,'unit_price',line->'unit_price',
      'line_total',-amount,'is_return',true,'notes','Return from '||(line->>'original_invoice_no')||
        case when (line->>'damaged')::boolean then ' (damaged)' else ' (sellable)' end));
  end loop;

  insert into public.sales_documents(id,doc_type,doc_no,customer_id,doc_date,subtotal,doc_discount_total,doc_discount_value,
    grand_total,paid_amount,balance_due,receivable_posted,status,payment_status,wholesale_exchange_id,exchange_return_total,
    exchange_returns,notes,created_by)
  values(invoice_id,'sales_invoice',invoice_no,customer_id,current_date,subtotal,discount,discount,
    sale_total,return_total+received,due,due>0,case when due=0 then 'completed' else 'confirmed' end,
    case when due=0 then 'paid' else 'partially_paid' end,p_exchange_id,return_total,display_returns,
    concat_ws(' | ',nullif(p_request->>'notes',''),'Return credit: '||return_total||'; extra payable: '||net_total),actor);
  for line in select value from jsonb_array_elements(sale_lines) loop
    product_id:=(line->>'product_id')::uuid; quantity:=(line->>'qty')::numeric;
    select * into product from public.products p where p.id=product_id;
    select * into stock from public.stock_balances s where s.product_id=product_id;
    if product.is_active=false or quantity>greatest(0,stock.qty_on_hand-stock.qty_reserved) then
      raise exception 'Not enough unreserved sellable stock for %',product.name;
    end if;
    cost:=round(quantity*product.weighted_cost_lkr,2); sale_cost:=sale_cost+cost;
    amount:=(line->>'line_total')::numeric;
    insert into public.sales_document_items(sales_document_id,product_id,qty,base_qty,unit_price,line_discount,
      discount_value,line_total,unit_cost_snapshot,line_profit,notes)
    values(invoice_id,product_id,quantity,quantity,(line->>'unit_price')::numeric,
      case when coalesce((line->>'warranty')::boolean,false) then 0 else coalesce((line->>'discount')::numeric,0) end,
      case when coalesce((line->>'warranty')::boolean,false) then 0 else coalesce((line->>'discount')::numeric,0) end,
      amount,product.weighted_cost_lkr,amount-cost,
      case when coalesce((line->>'warranty')::boolean,false) then 'Warranty Replacement (Rs. 0) '||coalesce(line->>'notes','') else nullif(line->>'notes','') end);
    update public.stock_balances s set qty_on_hand=s.qty_on_hand-quantity,
      qty_available=greatest(0,s.qty_on_hand-quantity-s.qty_reserved),
      qty_damaged=s.qty_damaged+case when coalesce((line->>'warranty')::boolean,false) then quantity else 0 end,
      updated_at=now() where s.product_id=product_id;
    insert into public.stock_movements(product_id,movement_type,reference_doc_type,reference_doc_id,reference_doc_no,
      qty_change,unit_cost_snapshot,balance_after,notes,created_by)
    values(product_id,'sales_invoice','sales_documents',invoice_id,invoice_no,-quantity,product.weighted_cost_lkr,
      stock.qty_on_hand-quantity,'Exchange replacement',actor);
  end loop;
  update public.sales_documents d set total_cost_snapshot=sale_cost,gross_profit=sale_total-sale_cost,
    gross_profit_pct=case when sale_total>0 then (sale_total-sale_cost)/sale_total*100 else 0 end where d.id=invoice_id;
  for tender in select value from jsonb_array_elements(p_request->'payments') loop
    amount:=(tender->>'amount')::numeric;
    if amount<=0 or tender->>'method' in ('credit','cod') then continue; end if;
    payment_index:=payment_index+1; payment_id:=gen_random_uuid();
    insert into public.payments(id,payment_no,payment_type,party_type,party_id,payment_date,amount,payment_method,
      sales_doc_id,source_key,reference,notes,created_by)
    values(payment_id,'PAY-'||invoice_no||'-'||payment_index,'sales_receipt','customer',customer_id,current_date,amount,
      tender->>'method',invoice_id,'exchange:'||p_exchange_id||':'||payment_index,invoice_no,'Extra payment for exchange',actor);
    if tender->>'method'='cheque' then
      details:=tender->'cheque_details'; cheque_id:=gen_random_uuid();
      insert into public.cheque_register(id,cheque_no,direction,party_type,party_id,payment_id,sales_document_id,
        bank_name,branch,cheque_date,received_or_issued_date,amount,status,notes)
      values(cheque_id,details->>'cheque_no','received','customer',customer_id,payment_id,invoice_id,
        details->>'bank_name',details->>'branch',(details->>'cheque_date')::date,current_date,amount,'received','Exchange '||invoice_no);
      update public.payments p set cheque_id=cheque_id where p.id=payment_id;
    end if;
  end loop;
  update public.customers c set current_receivable=c.current_receivable+due,updated_at=now()
    where c.id=customer_id returning c.current_receivable into receivable;
  select to_jsonb(d)||jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(i))
    from public.sales_document_items i where i.sales_document_id=d.id),'[]'::jsonb))
    into invoice from public.sales_documents d where d.id=invoice_id;
  result:=jsonb_build_object('invoice',invoice,'customer_receivable',receivable,'net_total',net_total);
  update public.wholesale_pos_exchanges t set invoice_id=invoice_id,response=result where t.id=p_exchange_id;
  return result;
end;
$$;

-- Preserve source quantities/prices and completed exchange stock history.
-- Settlement is still allowed (paid_amount, balance_due, payment_status).
create or replace function public.guard_wholesale_exchange_history_v20()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare protected boolean;
begin
  select exists(select 1 from public.wholesale_pos_exchanges t where t.id=old.wholesale_exchange_id and t.response is not null)
    or exists(select 1 from public.sales_documents cn where cn.original_invoice_id=old.id and cn.doc_type='credit_note' and cn.status<>'cancelled')
    into protected;
  if protected then
    if tg_op='DELETE' then raise exception 'Documents linked to returns cannot be deleted'; end if;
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
drop trigger if exists guard_wholesale_exchange_history on public.sales_documents;
create trigger guard_wholesale_exchange_history before update or delete on public.sales_documents
  for each row execute function public.guard_wholesale_exchange_history_v20();

create or replace function public.guard_wholesale_exchange_items_v20()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare document_id uuid;
begin
  if tg_op='INSERT' then document_id:=new.sales_document_id; else document_id:=old.sales_document_id; end if;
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
drop trigger if exists guard_wholesale_exchange_items on public.sales_document_items;
create trigger guard_wholesale_exchange_items before insert or update or delete on public.sales_document_items
  for each row execute function public.guard_wholesale_exchange_items_v20();

revoke all on function public.wholesale_return_candidates_v20(uuid,text) from public,anon;
revoke all on function public.wholesale_post_exchange_v20(uuid,jsonb) from public,anon;
revoke all on function public.guard_wholesale_exchange_history_v20() from public,anon,authenticated;
revoke all on function public.guard_wholesale_exchange_items_v20() from public,anon,authenticated;
grant execute on function public.wholesale_return_candidates_v20(uuid,text) to authenticated;
grant execute on function public.wholesale_post_exchange_v20(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
