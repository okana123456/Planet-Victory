begin;
create table pv.pending_business (
  ticket uuid primary key default gen_random_uuid(),
  email text not null,
  business_name text not null,
  admin_name text not null,
  expires_at timestamptz not null default now() + interval '48 hours'
);
alter table pv.pending_business enable row level security;
revoke all on pv.pending_business from public,anon,authenticated;

-- The browser receives an opaque ticket. Auth metadata never contains the registration key.
create function public.pv_prepare_business(email text, business_name text, admin_name text, registration_key text)
returns uuid language plpgsql security definer set search_path=pg_catalog,pv as $$
declare ticket_id uuid;
begin
  perform public.pv_check_key(registration_key);
  if coalesce(length(btrim(email)),0) not between 3 and 254 or
     coalesce(length(btrim(business_name)),0) not between 1 and 120 or
     coalesce(length(btrim(admin_name)),0) not between 1 and 100 then
    raise exception 'Enter a business name, administrator name and email.';
  end if;
  if exists(select from pv.businesses where lower(name)=lower(btrim(business_name))) then
    raise exception 'This business name is already registered.';
  end if;
  delete from pv.pending_business where expires_at<=now();
  insert into pv.pending_business(email,business_name,admin_name)
  values(lower(btrim(email)),btrim(business_name),btrim(admin_name)) returning ticket into ticket_id;
  return ticket_id;
end $$;
revoke all on function public.pv_prepare_business(text,text,text,text) from public,anon,authenticated;
grant execute on function public.pv_prepare_business(text,text,text,text) to anon,authenticated;

create function pv.finish_business() returns trigger language plpgsql security definer
set search_path=pg_catalog,pv as $$
declare pending pv.pending_business; company uuid;
begin
  if new.email_confirmed_at is null or new.raw_user_meta_data->>'pv_ticket' is null then
    return new;
  end if;
  if exists(select from pv.staff where id=new.id) then return new; end if;
  select * into pending from pv.pending_business
    where ticket::text=new.raw_user_meta_data->>'pv_ticket'
      and email=lower(new.email) and expires_at>now() for update;
  if not found then return new; end if;
  insert into pv.businesses(name) values(pending.business_name)
    on conflict do nothing returning id into company;
  if company is null then return new; end if;
  insert into pv.staff(id,business,name,role) values(new.id,company,pending.admin_name,'admin');
  delete from pv.pending_business where ticket=pending.ticket;
  return new;
end $$;
revoke all on function pv.finish_business() from public,anon,authenticated;
create trigger pv_confirm_business after insert or update of email_confirmed_at on auth.users
  for each row when (new.email_confirmed_at is not null) execute function pv.finish_business();
commit;
