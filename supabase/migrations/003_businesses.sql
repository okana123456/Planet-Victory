begin;
lock table pv.staff,pv.branches,pv.groups,pv.clients,pv.loans,pv.entries,pv.events,pv.requests in access exclusive mode;
do $$
begin
  if exists(select from pv.staff union all select from pv.branches union all select from pv.groups
    union all select from pv.clients union all select from pv.entries union all select from pv.events
    union all select from pv.requests union all select from pv.loans) then
    raise exception 'Business records exist. Stop and prepare a scoped migration.';
  end if;
end $$;
create extension if not exists pgcrypto with schema extensions;
create table pv.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now()
);
create unique index businesses_name on pv.businesses(lower(name));
create table pv.registration (
  singleton boolean primary key default true check(singleton),
  key_hash text not null
);
alter table pv.businesses enable row level security;
alter table pv.registration enable row level security;
alter table pv.branches drop constraint branches_name_key,
  add column business uuid not null references pv.businesses,
  add unique(business,name), add unique(business,id);
alter table pv.staff add column business uuid not null references pv.businesses,
  add foreign key(business,branch) references pv.branches(business,id);
alter table pv.clients drop constraint clients_reference_key,
  add column business uuid not null references pv.businesses,
  add unique(business,reference), add unique(business,id);
alter table pv.loans drop constraint loans_legacy_ref_key,
  add column business uuid not null references pv.businesses,
  add unique(business,legacy_ref),
  add foreign key(business,client) references pv.clients(business,id);

create function public.pv_check_key(registration_key text)
returns void language plpgsql security definer set search_path=pg_catalog,pv as $$
begin
  if registration_key is null or octet_length(registration_key)>72 or not exists(
    select from pv.registration where key_hash=extensions.crypt(registration_key,key_hash)
  ) then raise exception 'Invalid business registration key.'; end if;
end $$;
create function public.pv_register(business_name text, admin_name text, registration_key text)
returns void language plpgsql security definer set search_path=pg_catalog,pv as $$
declare owner_id uuid:=auth.uid(); company_id uuid;
begin
  if owner_id is null or not exists(select from auth.users where id=owner_id and email_confirmed_at is not null) then
    raise exception 'Confirm your administrator email and sign in first.';
  end if;
  perform public.pv_check_key(registration_key);
  if coalesce(length(btrim(business_name)),0) not between 1 and 120 or
     coalesce(length(btrim(admin_name)),0) not between 1 and 100 then
    raise exception 'Enter a business name and administrator name.';
  end if;
  if exists(select from pv.staff where id=owner_id) then
    raise exception 'This email already belongs to a business. Sign in or use a different email.';
  end if;
  if exists(select from pv.businesses where lower(name)=lower(btrim(business_name))) then
    raise exception 'This business name is already registered.';
  end if;
  insert into pv.businesses(name) values(btrim(business_name)) returning id into company_id;
  insert into pv.staff(id,business,name,role) values(owner_id,company_id,btrim(admin_name),'admin');
end $$;
revoke all on function public.pv_check_key(text),public.pv_register(text,text,text) from public,anon,authenticated;
grant execute on function public.pv_check_key(text) to anon,authenticated;
grant execute on function public.pv_register(text,text,text) to authenticated;

create or replace function pv.issue(c uuid, d jsonb) returns void language plpgsql as $$
declare q jsonb; l uuid; day_no integer; first_day date;
begin
  q:=pv.quote(pv.money(d->>'price'),pv.money(d->>'weekly'));
  if (select count(*) from pv.loans where client=c and balance>0)>=3 then
    raise exception 'Client already has three active loans.';
  end if;
  if exists(select 1 from pv.loans where client=c and balance>0 and pv.due(loans)>0) then
    raise exception 'Account in arrears. Clear the overdue amount before approval.';
  end if;
  if pv.funds(c,'savings')<(q->>'required')::numeric then
    raise exception 'Insufficient savings. KSh % required for deposit and fee.',q->>'required';
  end if;
  select weekday into day_no from pv.groups join pv.clients on team=groups.id where clients.id=c;
  first_day:=pv.today()+1+((day_no-extract(isodow from pv.today())::int+6)%7);
  insert into pv.loans(business,client,item,price,interest,weekly,first_due,opening,balance,issued)
  values((select business from pv.clients where id=c),c,btrim(d->>'item'),(q->>'price')::numeric,(q->>'interest')::numeric,
    (q->>'weekly')::numeric,first_day,(q->>'opening')::numeric,(q->>'opening')::numeric,pv.today())
  returning id into l;
  perform pv.post(c,l,'savings',-(q->>'fee')::numeric,'Processing fee');
  perform pv.post(c,l,'charges',(q->>'fee')::numeric,'Processing fee');
  perform pv.post(c,l,'savings',-(q->>'deposit')::numeric,'Item deposit');
  perform pv.post(c,l,'loan',(q->>'opening')::numeric,'Loan after deposit');
end $$;

create or replace function pv.import_loans(rows jsonb) returns void language plpgsql as $$
declare row_data jsonb; c uuid; l uuid; v numeric; due_date date;
begin
  if jsonb_array_length(rows) not between 1 and 500 then raise exception 'Import 1–500 loans per batch.'; end if;
  for row_data in select * from jsonb_array_elements(rows) order by value->>'client' loop
    select cl.id into c from pv.clients cl join pv.groups g on g.id=cl.team
    join pv.branches b on b.id=g.branch join pv.staff s on s.business=b.business
    where s.id=auth.uid() and s.active and s.role='admin'
      and cl.reference=btrim(row_data->>'client') for update of cl;
    if not found then raise exception 'Unknown client reference %',row_data->>'client'; end if;
    if coalesce(btrim(row_data->>'ref'),'')='' then raise exception 'A unique loan reference is required.'; end if;
    v:=pv.money(row_data->>'balance');
    due_date:=(row_data->>'nextDue')::date;
    if due_date<=pv.today() then raise exception 'Use the next future due date and include current arrears separately.'; end if;
    insert into pv.loans(business,client,item,weekly,first_due,opening,balance,legacy_ref,opening_arrears,issued)
    values((select business from pv.staff where id=auth.uid()),c,btrim(row_data->>'item'),pv.money(row_data->>'weekly'),due_date,v,v,
      btrim(row_data->>'ref'),pv.money(row_data->>'arrears'),pv.today()) returning id into l;
    perform pv.post(c,l,'loan',v,'Imported opening balance');
  end loop;
end $$;
create or replace function public.pv_action(action text, payload jsonb, token uuid)
returns void language plpgsql security definer set search_path=pv,pg_catalog as $$
declare s pv.staff; c uuid; g uuid; r pv.requests; v numeric;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  insert into pv.events values(token,s.id,action,payload,now()) on conflict do nothing;
  if not found then
    if exists(select 1 from pv.events e where e.id=token and e.actor=s.id and e.action=pv_action.action and e.payload=pv_action.payload) then return; end if;
    raise exception 'Duplicate transaction ID.';
  end if;
  if action='branch' and s.role='admin' then
    insert into pv.branches(business,name) values(s.business,btrim(payload->>'name'));
  elsif action='staff' and s.role='admin' then
    insert into pv.staff(business,id,name,role,branch)
    select s.business,id,btrim(payload->>'name'),payload->>'role',nullif(payload->>'branch','')::uuid
    from auth.users where lower(email)=lower(btrim(payload->>'email'))
      and payload->>'role' in ('assistant','officer')
      and exists(select from pv.branches where business=s.business and id=(payload->>'branch')::uuid);
    if not found then raise exception 'Select a branch and employee role and create the login in Supabase Auth first.'; end if;
  elsif action='group' and s.role in ('admin','assistant') then
    insert into pv.groups(branch,name,weekday)
    select id,btrim(payload->>'name'),(payload->>'weekday')::int from pv.branches
    where business=s.business and id=coalesce(s.branch,(payload->>'branch')::uuid);
    if not found then raise exception 'Choose a branch in your business.'; end if;
  elsif action='client' and s.role in ('admin','officer') then
    select gr.id into g from pv.groups gr join pv.branches b on b.id=gr.branch
    where b.business=s.business and gr.id=(payload->>'team')::uuid and (s.branch is null or gr.branch=s.branch);
    if not found then raise exception 'Choose a group in your branch.'; end if;
    insert into pv.clients(business,team,name,phone,reference) values(s.business,g,btrim(payload->>'name'),btrim(payload->>'phone'),btrim(payload->>'reference')) returning id into c;
    if payload->>'existing'='true' then
      if s.role<>'admin' then raise exception 'Only the super admin can add existing clients.'; end if;
    else
      if payload->>'received' is distinct from 'true' then raise exception 'Confirm receipt of KSh 50 registration fee.'; end if;
      perform pv.post(c,null,'charges',50,'Registration fee');
    end if;
  elsif action='import' and s.role='admin' then
    perform pv.import_loans(payload->'rows');
  elsif action in ('loan','saving','payment','charge','approve','reject') then
    if action in ('approve','reject') then
      if s.role<>'admin' then raise exception 'Only the super admin can decide requests.'; end if;
      select * into r from pv.requests where id=(payload->>'id')::uuid and status='pending'
        and submitted_by in (select id from pv.staff where business=s.business) for update;
      if not found then raise exception 'Request already decided or unavailable.'; end if;
      c:=r.client;
    else
      if action='loan' and s.role='officer' then raise exception 'Loan applications require an office assistant.'; end if;
      c:=(payload->>'client')::uuid;
    end if;
    perform 1 from pv.clients join pv.groups on groups.id=team
      where clients.id=c and clients.business=s.business and (s.branch is null or groups.branch=s.branch) for update of clients;
    if not found then raise exception 'Client unavailable in your branch.'; end if;
    if action='reject' then
      update pv.requests set status='rejected',decided_by=s.id,decided_at=now() where id=r.id;
    elsif action='approve' then
      perform pv.settle(c);
      perform pv.approve(r);
      update pv.requests set status='approved',decided_by=s.id,decided_at=now() where id=r.id;
    else
      if action='loan' then
        if coalesce(btrim(payload->>'item'),'')='' then raise exception 'Enter the item name.'; end if;
        payload:=payload||pv.quote(pv.money(payload->>'price'),pv.money(payload->>'weekly'));
      else
        v:=pv.money(payload->>'amount');
        if v<=0 then raise exception 'Amount must be positive.'; end if;
        if action='saving' and v<50 and payload->>'source' is distinct from 'shop' then raise exception 'Minimum meeting contribution is KSh 50.'; end if;
        if action='payment' and not exists(select 1 from pv.loans where id=(payload->>'loan')::uuid and client=c and balance>0) then raise exception 'Select an active loan.'; end if;
        if action='charge' and coalesce(btrim(payload->>'note'),'')='' then raise exception 'Enter a charge description.'; end if;
      end if;
      insert into pv.requests(client,kind,details,submitted_by) values(c,action,payload,s.id);
    end if;
  else raise exception 'Action unavailable for this role.';
  end if;
end $$;

create or replace function public.pv_view(selected uuid default null, search text default '', page_no integer default 0)
returns jsonb language plpgsql security definer set search_path=pv,pg_catalog as $$
declare s pv.staff; result jsonb;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  if selected is not null then
    perform 1 from pv.clients c join pv.groups g on g.id=c.team
      where c.id=selected and c.business=s.business and (s.branch is null or s.branch=g.branch) for update of c;
    if not found then raise exception 'Client unavailable in your branch.'; end if;
    perform pv.settle(selected);
    return jsonb_build_object(
      'client',(select to_jsonb(c) from pv.clients c where id=selected),
      'savings',pv.funds(selected,'savings'),'excess',pv.funds(selected,'excess'),
      'charges',pv.funds(selected,'charges'),
      'loans',(select coalesce(jsonb_agg(to_jsonb(l)||jsonb_build_object('due',pv.due(l)) order by issued desc),'[]') from pv.loans l where client=selected),
      'entries',(select coalesce(jsonb_agg(e order by id desc),'[]') from
        (select * from pv.entries where client=selected order by id desc limit 50) e));
  end if;
  with teams as (select g.* from pv.groups g join pv.branches b on b.id=g.branch
    where b.business=s.business and (s.branch is null or g.branch=s.branch)),
  members as (select c.*,g.name as group_name from pv.clients c join teams g on c.team=g.id),
  active as (select l.* from pv.loans l join members m on l.client=m.id where balance>0),
  pending as (select r.*,m.name,m.reference,t.name as submitted from pv.requests r
    join members m on m.id=r.client join pv.staff t on t.id=r.submitted_by where status='pending')
  select jsonb_build_object('staff',s,'business',(select name from pv.businesses where id=s.business),'today',pv.today(),
    'branches',(select coalesce(jsonb_agg(b order by name),'[]') from pv.branches b where b.business=s.business and (s.branch is null or id=s.branch)),
    'employees',(select coalesce(jsonb_agg(t order by name),'[]') from pv.staff t where t.business=s.business and s.role='admin'),
    'groups',(select coalesce(jsonb_agg(g order by name),'[]') from teams g),
    'clients',(select coalesce(jsonb_agg(m order by name,id),'[]') from
      (select * from members where concat_ws(' ',name,phone,reference,group_name) ilike '%'||search||'%'
        order by name,id limit 26 offset greatest(0,page_no)*25) m),
    'count',(select count(*) from members),
    'outstanding',(select coalesce(sum(balance),0) from active),
    'due',(select coalesce(sum(pv.due(a)),0) from active a),
    'pending',(select count(*) from pending),
    'requests',(select coalesce(jsonb_agg(r order by created_at),'[]') from
      (select * from pending order by created_at limit 50) r)
  ) into result;
  return result;
end $$;
commit;
