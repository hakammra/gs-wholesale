-- Wholesale only. Read-only, complete financial snapshot + verified opening
-- HISTORY metadata. This migration never changes existing financial balances.
begin;
create index if not exists reporting_sales_items_document_v24 on public.sales_document_items(sales_document_id);
create index if not exists reporting_purchase_items_document_v24 on public.purchase_receipt_items(purchase_receipt_id);
create index if not exists reporting_transit_items_document_v24 on public.transit_shipment_items(transit_shipment_id);
create table if not exists public.wholesale_history_openings (
  id uuid primary key default gen_random_uuid(),
  party_type text not null check(party_type in ('customer','supplier','payment_account')),
  party_key text not null,
  amount numeric(14,2) not null check(amount<>0),
  effective_date date,
  source_note text not null check(length(trim(source_note))>0),
  already_included boolean not null default true check(already_included),
  created_at timestamptz not null default now(),
  unique(party_type,party_key)
);
comment on table public.wholesale_history_openings is 'Verified pre-system balances ALREADY included in recorded totals. Metadata only; never inferred from a mismatch or posted again. NULL date means unknown.';
alter table public.wholesale_history_openings enable row level security;
revoke all on public.wholesale_history_openings from public,anon,authenticated;
grant select on public.wholesale_history_openings to authenticated;
drop policy if exists wholesale_opening_read on public.wholesale_history_openings;
create policy wholesale_opening_read on public.wholesale_history_openings for select to authenticated using(public.is_wholesale_staff());

create or replace function public.wholesale_record_existing_opening_v24(
  p_party_type text,p_party_key text,p_amount numeric,p_effective_date date,p_source_note text,p_already_included boolean
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
  if public.is_wholesale_admin() is distinct from true then raise exception 'Administrator PIN required'; end if;
  if p_already_included is distinct from true then raise exception 'This records an EXISTING opening only, not a new balance adjustment'; end if;
  if p_amount is null or p_amount=0 or p_amount='NaN'::numeric or nullif(trim(p_source_note),'') is null then raise exception 'Verified amount and source are required'; end if;
  if p_party_type='customer' then
    perform 1 from public.customers c where c.id::text=p_party_key;
  elsif p_party_type='supplier' then
    perform 1 from public.suppliers s where s.id::text=p_party_key;
  elsif p_party_type='payment_account' then
    perform 1 where p_party_key in ('cash','bank','card','other') or exists(select 1 from public.bank_accounts b where 'bank:'||b.id::text=p_party_key);
  else raise exception 'Invalid opening type'; end if;
  if not found then raise exception 'Opening profile/account not found'; end if;
  insert into public.wholesale_history_openings(party_type,party_key,amount,effective_date,source_note)
    values(p_party_type,p_party_key,round(p_amount,2),p_effective_date,trim(p_source_note))
    on conflict(party_type,party_key) do update set amount=excluded.amount,effective_date=excluded.effective_date,source_note=excluded.source_note
    returning to_jsonb(wholesale_history_openings) into result;
  return result;
end;
$$;

create or replace function public.wholesale_reporting_snapshot_v24()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare result jsonb; offsets jsonb:='[]'::jsonb; groups jsonb:='[]'::jsonb;
begin
  if public.is_wholesale_staff() is distinct from true then raise exception 'Email login and staff PIN required'; end if;
  -- One JSON result bypasses PostgREST row-count limits. All subqueries use
  -- the same statement snapshot. No browser paging of mutable source records.
  select jsonb_build_object('version',24,'as_of',statement_timestamp(),
    'sales',(select coalesce(jsonb_agg(to_jsonb(d)||jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from public.sales_document_items i where i.sales_document_id=d.id),'[]'::jsonb)) order by d.created_at,d.id),'[]'::jsonb) from public.sales_documents d),
    'purchases',(select coalesce(jsonb_agg(to_jsonb(d)||jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from public.purchase_receipt_items i where i.purchase_receipt_id=d.id),'[]'::jsonb)) order by d.created_at,d.id),'[]'::jsonb) from public.purchase_receipts d),
    'shipments',(select coalesce(jsonb_agg(to_jsonb(d)||jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from public.transit_shipment_items i where i.transit_shipment_id=d.id),'[]'::jsonb)) order by d.created_at,d.id),'[]'::jsonb) from public.transit_shipments d),
    'payments',(select coalesce(jsonb_agg(to_jsonb(p) order by p.created_at,p.id),'[]'::jsonb) from public.payments p),
    'allocations',(select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]'::jsonb) from public.payment_allocations a),
    'cheques',(select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at,c.id),'[]'::jsonb) from public.cheque_register c),
    'products',(select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]'::jsonb) from public.products p),
    'customers',(select coalesce(jsonb_agg(to_jsonb(c) order by c.id),'[]'::jsonb) from public.customers c),
    'suppliers',(select coalesce(jsonb_agg(to_jsonb(s) order by s.id),'[]'::jsonb) from public.suppliers s),
    'stock',(select coalesce(jsonb_agg(to_jsonb(s) order by s.product_id),'[]'::jsonb) from public.stock_balances s),
    'movements',(select coalesce(jsonb_agg(to_jsonb(m) order by m.created_at,m.id),'[]'::jsonb) from public.stock_movements m),
    'accounts',(select coalesce(jsonb_agg(to_jsonb(b) order by b.id),'[]'::jsonb) from public.bank_accounts b),
    'openings',(select coalesce(jsonb_agg(to_jsonb(o) order by o.id),'[]'::jsonb) from public.wholesale_history_openings o),
    'landedCosts',(select coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb) from public.landed_costs l)
  ) into result;
  if to_regclass('public.wholesale_return_balance_allocations') is not null then
    execute 'select coalesce(jsonb_agg(to_jsonb(a)),''[]''::jsonb) from public.wholesale_return_balance_allocations a' into offsets;
  end if;
  if to_regclass('public.transit_product_groups') is not null then
    execute 'select coalesce(jsonb_agg(to_jsonb(g)),''[]''::jsonb) from public.transit_product_groups g' into groups;
  end if;
  result:=result||jsonb_build_object('offsets',offsets,'groups',groups);
  return result||jsonb_build_object('counts',(select jsonb_object_agg(key,jsonb_array_length(value)) from jsonb_each(result) where jsonb_typeof(value)='array'));
end;
$$;
revoke all on function public.wholesale_record_existing_opening_v24(text,text,numeric,date,text,boolean) from public,anon;
revoke all on function public.wholesale_reporting_snapshot_v24() from public,anon;
grant execute on function public.wholesale_record_existing_opening_v24(text,text,numeric,date,text,boolean) to authenticated;
grant execute on function public.wholesale_reporting_snapshot_v24() to authenticated;
notify pgrst,'reload schema';
commit;
