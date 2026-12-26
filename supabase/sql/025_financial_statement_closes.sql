-- Run after 024_reporting_history_read_model.sql in Wholesale Supabase.
-- Verified reporting balances only. This does not post financial transactions.
begin;

create table if not exists public.wholesale_statement_closes (
  close_date date primary key,
  balances jsonb not null check (jsonb_typeof(balances) = 'object'),
  source_note text not null check (length(btrim(source_note)) between 1 and 500),
  revision integer not null default 1 check (revision >= 1),
  updated_at timestamptz not null default now()
);

alter table public.wholesale_statement_closes enable row level security;
revoke all on public.wholesale_statement_closes from public, anon, authenticated;
grant select on public.wholesale_statement_closes to authenticated;
drop policy if exists wholesale_statement_closes_read on public.wholesale_statement_closes;
create policy wholesale_statement_closes_read on public.wholesale_statement_closes
  for select to authenticated using ((select public.is_wholesale_staff()));

create or replace function public.wholesale_save_statement_close_v25(
  p_close_date date,
  p_balances jsonb,
  p_source_note text,
  p_expected_revision integer
) returns public.wholesale_statement_closes
language plpgsql security definer set search_path = ''
as $$
declare
  field text;
  value numeric;
  saved public.wholesale_statement_closes;
  fields constant text[] := array[
    'inventory', 'transit', 'receivables', 'chequesReceived', 'supplierAdvances',
    'payables', 'chequesIssued', 'customerCredits'
  ];
begin
  if public.is_wholesale_admin() is distinct from true then
    raise exception 'Administrator PIN required';
  end if;
  if p_close_date is null or p_close_date < date '2000-01-01'
      or p_close_date > (now() at time zone 'Asia/Colombo')::date then
    raise exception 'Select a valid closing date';
  end if;
  if length(btrim(coalesce(p_source_note, ''))) not between 1 and 500 then
    raise exception 'Enter the source used to verify these balances';
  end if;
  if jsonb_typeof(p_balances) is distinct from 'object' then
    raise exception 'Enter each closing balance';
  end if;
  if not (p_balances ?& fields) or p_balances - fields <> '{}'::jsonb then
    raise exception 'Enter each closing balance, including zeros';
  end if;
  foreach field in array fields loop
    if jsonb_typeof(p_balances -> field) is distinct from 'number' then
      raise exception 'Enter a number for each closing balance';
    end if;
    value := (p_balances ->> field)::numeric;
    if value < 0 or value >= 1000000000000 or value <> round(value, 2) then
      raise exception 'Use nonnegative LKR amounts with up to two decimal places';
    end if;
  end loop;
  if p_expected_revision is null then
    insert into public.wholesale_statement_closes(close_date, balances, source_note)
    values (p_close_date, p_balances, btrim(p_source_note))
    on conflict (close_date) do nothing
    returning * into saved;
  else
    update public.wholesale_statement_closes
      set balances = p_balances, source_note = btrim(p_source_note),
        revision = revision + 1, updated_at = now()
      where close_date = p_close_date and revision = p_expected_revision
      returning * into saved;
  end if;
  if not found then
    raise exception 'This close was changed elsewhere. Refresh and review it before saving.';
  end if;
  return saved;
end;
$$;

revoke all on function public.wholesale_save_statement_close_v25(date, jsonb, text, integer) from public, anon, authenticated;
grant execute on function public.wholesale_save_statement_close_v25(date, jsonb, text, integer) to authenticated;
notify pgrst, 'reload schema';
commit;
