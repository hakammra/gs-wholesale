-- Run in Wholesale Supabase. Safe to rerun; existing customers are not renumbered.
-- Supports both the updated app (code omitted) and older cached clients that
-- still submit CUST-<customer count + 1>.
begin;

lock table public.customers in share row exclusive mode;
create table if not exists public.wholesale_customer_numbering (
  id boolean primary key default true check (id),
  last_number bigint not null default 0 check (last_number >= 0)
);
alter table public.wholesale_customer_numbering enable row level security;
revoke all on public.wholesale_customer_numbering from public, anon, authenticated;
insert into public.wholesale_customer_numbering(id,last_number)
select true,coalesce(max(substring(c.customer_code from 6)::bigint),0)
from public.customers c
where c.customer_code ~ '^CUST-[0-9]{1,18}$'
on conflict(id) do update set last_number=greatest(
  wholesale_customer_numbering.last_number,excluded.last_number
);

create or replace function public.assign_wholesale_customer_code_v21()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  allocated bigint;
  existing_code text;
begin
  -- Row locking serializes all allocators, including old devices submitting
  -- the same explicit numeric code at the same time.
  select n.last_number into allocated from public.wholesale_customer_numbering n
  where n.id=true for update;
  if not found then raise exception 'Customer numbering is not configured. Run migration 021_unique_customer_codes.sql'; end if;

  -- INSERT ... ON CONFLICT(id) is also used for safe retries/imports. Preserve
  -- the previously assigned identity instead of renumbering that customer.
  select c.customer_code into existing_code from public.customers c where c.id=new.id;
  if found and (nullif(trim(new.customer_code),'') is null or new.customer_code ~ '^CUST-[0-9]+$') then
    new.customer_code:=existing_code;
    return new;
  end if;

  if nullif(trim(new.customer_code),'') is null or (
    new.customer_code ~ '^CUST-[0-9]+$' and exists(
      select 1 from public.customers c where c.customer_code=new.customer_code and c.id<>new.id
    )
  ) then
    loop
      allocated:=allocated+1;
      new.customer_code:='CUST-'||lpad(allocated::text,greatest(3,length(allocated::text)),'0');
      exit when not exists(select 1 from public.customers c where c.customer_code=new.customer_code);
    end loop;
  elsif new.customer_code ~ '^CUST-[0-9]{1,18}$' then
    allocated:=greatest(allocated,substring(new.customer_code from 6)::bigint);
  end if;
  -- Custom identities (for example RTL-STORE) remain unchanged, and their
  -- duplicate-code errors are never silently turned into a different account.
  update public.wholesale_customer_numbering n set last_number=allocated where n.id=true;
  return new;
end;
$$;
revoke all on function public.assign_wholesale_customer_code_v21() from public, anon, authenticated;
drop trigger if exists assign_wholesale_customer_code on public.customers;
create trigger assign_wholesale_customer_code before insert on public.customers
for each row execute function public.assign_wholesale_customer_code_v21();

notify pgrst,'reload schema';
commit;
