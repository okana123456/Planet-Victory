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
do $$ begin
  if exists(select from pv.businesses) then raise exception 'Businesses exist. Stop rollback.'; end if;
end $$;
drop function public.pv_register(text,text,text),public.pv_check_key(text);
alter table pv.staff drop column business;
alter table pv.loans drop column business, add unique(legacy_ref);
alter table pv.clients drop column business, add unique(reference);
alter table pv.branches drop column business, add unique(name);
drop table pv.registration,pv.businesses;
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
  insert into pv.loans(client,item,price,interest,weekly,first_due,opening,balance,issued)
  values(c,btrim(d->>'item'),(q->>'price')::numeric,(q->>'interest')::numeric,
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
    select id into c from pv.clients where reference=btrim(row_data->>'client') for update;
    if not found then raise exception 'Unknown client reference %',row_data->>'client'; end if;
    if coalesce(btrim(row_data->>'ref'),'')='' then raise exception 'A unique loan reference is required.'; end if;
    v:=pv.money(row_data->>'balance');
    due_date:=(row_data->>'nextDue')::date;
    if due_date<=pv.today() then raise exception 'Use the next future due date and include current arrears separately.'; end if;
    insert into pv.loans(client,item,weekly,first_due,opening,balance,legacy_ref,opening_arrears,issued)
    values(c,btrim(row_data->>'item'),pv.money(row_data->>'weekly'),due_date,v,v,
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
    insert into pv.branches(name) values(btrim(payload->>'name'));
  elsif action='staff' and s.role='admin' then
    insert into pv.staff(id,name,role,branch)
    select id,btrim(payload->>'name'),payload->>'role',nullif(payload->>'branch','')::uuid
    from auth.users where lower(email)=lower(btrim(payload->>'email'));
    if not found then raise exception 'Create the login in Supabase Auth first.'; end if;
  elsif action='group' and s.role in ('admin','assistant') then
    insert into pv.groups(branch,name,weekday)
    values(coalesce(s.branch,(payload->>'branch')::uuid),btrim(payload->>'name'),(payload->>'weekday')::int);
  elsif action='client' and s.role in ('admin','officer') then
    select id into g from pv.groups where id=(payload->>'team')::uuid and (s.branch is null or branch=s.branch);
    if not found then raise exception 'Choose a group in your branch.'; end if;
    insert into pv.clients(team,name,phone,reference) values(g,btrim(payload->>'name'),btrim(payload->>'phone'),btrim(payload->>'reference')) returning id into c;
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
      select * into r from pv.requests where id=(payload->>'id')::uuid and status='pending' for update;
      if not found then raise exception 'Request already decided or unavailable.'; end if;
      c:=r.client;
    else
      if action='loan' and s.role='officer' then raise exception 'Loan applications require an office assistant.'; end if;
      c:=(payload->>'client')::uuid;
    end if;
    perform 1 from pv.clients join pv.groups on groups.id=team
      where clients.id=c and (s.branch is null or groups.branch=s.branch) for update of clients;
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
      where c.id=selected and (s.branch is null or s.branch=g.branch) for update of c;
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
  with teams as (select * from pv.groups where s.branch is null or branch=s.branch),
  members as (select c.*,g.name as group_name from pv.clients c join teams g on c.team=g.id),
  active as (select l.* from pv.loans l join members m on l.client=m.id where balance>0),
  pending as (select r.*,m.name,m.reference,t.name as submitted from pv.requests r
    join members m on m.id=r.client join pv.staff t on t.id=r.submitted_by where status='pending')
  select jsonb_build_object('staff',s,'today',pv.today(),
    'branches',(select coalesce(jsonb_agg(b order by name),'[]') from pv.branches b where s.branch is null or id=s.branch),
    'employees',(select coalesce(jsonb_agg(t order by name),'[]') from pv.staff t where s.role='admin'),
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
