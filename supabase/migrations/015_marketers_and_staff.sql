begin;
-- Planet Victoria 015. Run once after 014. All staff and ledger history is retained.
lock table pv.businesses,pv.staff,pv.groups,pv.clients,pv.entries,pv.loans,pv.requests,
 pv.events,pv.invitations,pv.items,pv.loan_terms in share row exclusive mode;
create schema pv_backup_015;
revoke all on schema pv_backup_015 from public,anon,authenticated;
create table pv_backup_015.audit as
select (select count(*) from pv.staff) staff,(select count(*) from pv.invitations) invitations,
 (select count(*) from pv.groups) groups,(select count(*) from pv.clients) members,
 (select count(*) from pv.requests) requests,(select count(*) from pv.loans) loans,
 (select count(*) from pv.entries) entries,(select coalesce(sum(balance),0) from pv.loans) outstanding,
 (select coalesce(sum(amount),0) from pv.entries where account='savings') savings,
 (select coalesce(sum(amount),0) from pv.entries where account='excess') excess,
 (select coalesce(sum(amount),0) from pv.entries where account='charges') charges;
create table pv_backup_015.functions as
select signature,pg_get_functiondef(signature::regprocedure) definition from unnest(array[
 'public.pv_save(text,jsonb,uuid)','public.pv_action(text,jsonb,uuid)','public.pv_work(text,jsonb,uuid)',
 'public.pv_list(text,jsonb)','public.pv_desk(text,uuid,integer,text)','public.pv_view(uuid,text,integer)',
 'pv.issue(uuid,jsonb)']) signature;
do $backup$
declare t text;
begin
  if to_regclass('pv.loan_terms') is null then raise exception 'Install 014 first.'; end if;
  foreach t in array array['businesses','staff','groups','clients','loans','entries','requests','events',
    'invitations','items','loan_terms','audit','functions'] loop
    if t not in ('audit','functions') then execute format('create table pv_backup_015.%I as table pv.%I',t,t); end if;
    execute format('alter table pv_backup_015.%I enable row level security',t);
    execute format('revoke all on pv_backup_015.%I from public,anon,authenticated',t);
  end loop;
end $backup$;

create table pv.retired_staff (
  employee uuid primary key references pv.staff, removed_by uuid not null references pv.staff,
  removed_at timestamptz not null default now()
);
create table pv.agents (
  id uuid primary key default gen_random_uuid(), business uuid not null references pv.businesses,
  name text not null check(btrim(name)<>''), phone text not null, active boolean not null default true,
  created_at timestamptz not null default now(), unique(business,id)
);
create unique index pv_agent_phone on pv.agents(business,pv.phone_key(phone));
create table pv.marketing_rates (
  business uuid primary key references pv.businesses,
  group_fee numeric(14,2), member_fee numeric(14,2), promotion_fee numeric(14,2),
  sale_fee numeric(14,2), sale_mode text not null check(sale_mode in ('fixed','percent')),
  check(sale_mode='fixed' or sale_fee<=100)
);
create table pv.agent_activity (
  id uuid primary key default gen_random_uuid(), business uuid not null, agent uuid not null,
  kind text not null check(kind in ('group','member','promotion','sale')), target uuid not null,
  day date not null, label text not null, value numeric(14,2), rate numeric(14,2),
  mode text not null, earned numeric(14,2), recorded_by uuid not null references pv.staff,
  paid_on date, paid_by uuid references pv.staff, payment_ref text,
  foreign key(business,agent) references pv.agents(business,id),
  unique(business,kind,target)
);
create index pv_agent_dates on pv.agent_activity(business,day desc,agent);
create unique index pv_agent_payment_ref on pv.agent_activity(business,pv.name_key(payment_ref)) where payment_ref is not null;
do $access$
declare t text;
begin
  foreach t in array array['retired_staff','agents','marketing_rates','agent_activity'] loop
    execute format('alter table pv.%I enable row level security',t);
    execute format('revoke all on pv.%I from public,anon,authenticated',t);
  end loop;
end $access$;

-- Revoking access retains the original actor on every posted entry and request.
create function pv.staff_change(s pv.staff,op text,d jsonb) returns void language plpgsql
set search_path=pg_catalog,pv as $$
declare employee pv.staff; invitation pv.invitations; target uuid:=(d->>'id')::uuid;
  replacement uuid:=nullif(d->>'replacement','')::uuid; branch_id uuid:=nullif(d->>'branch','')::uuid;
  full_name text:=nullif(btrim(d->>'name'),''); new_role text:=d->>'role'; enabled boolean;
begin
  if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
  if op in ('edit_invite','delete_invite') then
    select * into invitation from pv.invitations where ticket=target and business=s.business for update;
    if not found then raise exception 'This invitation is no longer pending. Refresh Staff & Permissions.'; end if;
    if op='delete_invite' then
      delete from pv.invitations where ticket=target;
      return;
    end if;
    if full_name is null or new_role is null or new_role not in ('officer','assistant')
      or not exists(select from pv.branches where id=branch_id and business=s.business) then
      raise exception 'Check the employee name, role and branch.';
    end if;
    update pv.invitations set name=full_name,role=new_role,branch=branch_id where ticket=target;
    return;
  end if;
  select * into employee from pv.staff where id=target and business=s.business for update;
  if not found then raise exception 'Employee unavailable.'; end if;
  if employee.role='admin' then
    if op='delete_staff' then raise exception 'The super admin account is protected.'; end if;
    if full_name is null then raise exception 'Enter the administrator name.'; end if;
    update pv.staff set name=full_name,phone=nullif(btrim(d->>'phone'),'') where id=target;
    return;
  end if;
  if exists(select from pv.retired_staff where retired_staff.employee=target) then raise exception 'This employee has already been removed.'; end if;
  enabled:=op<>'delete_staff' and coalesce((d->>'active')::boolean,employee.active);
  if op='staff' and (full_name is null or new_role is null or new_role not in ('officer','assistant')
     or not exists(select from pv.branches where id=branch_id and business=s.business)) then
    raise exception 'Check the employee name, role and branch.';
  end if;
  if not enabled or new_role<>'officer' or branch_id<>employee.branch then
    if replacement is not null and not exists(select from pv.staff where id=replacement and id<>target
      and business=s.business and active and role='officer' and branch=employee.branch for update) then
      raise exception 'Choose an active replacement officer in the original branch.';
    end if;
    if exists(select from pv.groups where officer=target) and not (d ? 'replacement') then
      raise exception 'Choose a replacement officer or leave the groups unassigned.';
    end if;
    update pv.groups set officer=replacement where officer=target and branch=employee.branch;
  end if;
  if op='delete_staff' then
    update pv.staff set active=false,permissions='{}' where id=target;
    insert into pv.retired_staff(employee,removed_by) values(target,s.id);
  else
    update pv.staff set name=full_name,phone=nullif(btrim(d->>'phone'),''),role=new_role,branch=branch_id,active=enabled,
      permissions=(select jsonb_object_agg(k,coalesce((d->'permissions'->>k)::boolean,false))
        from unnest(array['record_savings','record_repayments','submit_orders','view_reports','manage_inventory',
          'manage_suppliers','record_marketing']) k) where id=target;
  end if;
end $$;

-- Record each recruitment or sale at most once. Rates are captured at the time of credit.
create function pv.credit_agent(s pv.staff,agent_id uuid,k text,subject_id uuid,d jsonb) returns void language plpgsql
set search_path=pg_catalog,pv as $$
declare rates pv.marketing_rates; title text; day_value date; principal numeric; fee numeric; unit text:='fixed';
begin
  if agent_id is null then return; end if;
  if not pv.can(s,'record_marketing') then raise exception 'Marketing permission required.'; end if;
  if not exists(select from pv.agents where id=agent_id and business=s.business and (active or k='sale') for share) then
    raise exception 'Choose an available marketer.';
  end if;
  select * into rates from pv.marketing_rates where business=s.business;
  if k='group' then
    select g.name||' · '||g.code into title from pv.groups g join pv.branches b on b.id=g.branch
      where g.id=subject_id and b.business=s.business and pv.sees(s,g.branch,g.officer);
    day_value:=pv.today();
    fee:=rates.group_fee;
  elsif k='member' then
    select c.name||' · '||c.reference,c.registered_on into title,day_value from pv.clients c join pv.groups g on g.id=c.team
      where c.id=subject_id and c.business=s.business and pv.sees(s,g.branch,g.officer);
    fee:=rates.member_fee;
  elsif k='sale' then
    select l.item||' · '||c.name||' · '||pv.loan_number(l.id),l.issued,l.price into title,day_value,principal
      from pv.loans l join pv.clients c on c.id=l.client where l.id=subject_id and l.business=s.business and l.legacy_ref is null;
    fee:=rates.sale_fee;
    unit:=coalesce(rates.sale_mode,'fixed');
  elsif k='promotion' then
    title:=nullif(pv.name_text(d->>'product'),'');
    day_value:=pv.day(d->>'date');
    fee:=rates.promotion_fee;
  else raise exception 'Choose a valid activity.'; end if;
  if title is null then raise exception 'Check the selected record or product.'; end if;
  insert into pv.agent_activity(business,agent,kind,target,day,label,value,rate,mode,earned,recorded_by)
    values(s.business,agent_id,k,subject_id,coalesce(day_value,pv.today()),title,principal,fee,unit,
      case when unit='percent' then round(principal*fee/100,2) else fee end,s.id);
exception when unique_violation then raise exception 'This activity already has a marketer.';
end $$;

create unique index pv_agent_promotion on pv.agent_activity(business,agent,day,pv.name_key(label)) where kind='promotion';

create function pv.marketing_save(s pv.staff,op text,d jsonb,token uuid) returns void language plpgsql
set search_path=pg_catalog,pv as $$
declare selected uuid:=nullif(d->>'id','')::uuid; agent_id uuid:=nullif(d->>'agent','')::uuid;
  name_value text:=pv.name_text(d->>'name'); phone_value text:=btrim(d->>'phone');
  payment text:=nullif(btrim(d->>'payment_ref'),''); activity pv.agent_activity;
begin
  if op='promotion' then
    if agent_id is null then raise exception 'Choose a marketer.'; end if;
    perform pv.credit_agent(s,agent_id,'promotion',token,d);
    return;
  end if;
  if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
  if op='agent' then
    if coalesce(name_value,'')='' or pv.phone_key(phone_value) is null then raise exception 'Enter the marketer name and phone number.'; end if;
    if selected is null then
      insert into pv.agents(business,name,phone) values(s.business,name_value,phone_value);
    else
      update pv.agents set name=name_value,phone=phone_value,active=coalesce((d->>'active')::boolean,active)
        where id=selected and business=s.business;
      if not found then raise exception 'Marketer unavailable.'; end if;
    end if;
  elsif op='marketing_rates' then
    if coalesce(d->>'sale_mode','') not in ('fixed','percent') or
       (d->>'sale_mode'='percent' and nullif(d->>'sale_fee','')::numeric>100) then
      raise exception 'Use a valid commission type and a percentage up to 100.';
    end if;
    insert into pv.marketing_rates values(s.business,
      pv.money(coalesce(nullif(d->>'group_fee',''),'0')),pv.money(coalesce(nullif(d->>'member_fee',''),'0')),
      pv.money(coalesce(nullif(d->>'promotion_fee',''),'0')),pv.money(coalesce(nullif(d->>'sale_fee',''),'0')),d->>'sale_mode')
    on conflict(business) do update set group_fee=excluded.group_fee,member_fee=excluded.member_fee,
      promotion_fee=excluded.promotion_fee,sale_fee=excluded.sale_fee,sale_mode=excluded.sale_mode;
  elsif op='credit_agent' then
    if agent_id is null or coalesce(d->>'kind','') not in ('group','member','sale') then raise exception 'Choose the marketer and record.'; end if;
    perform pv.credit_agent(s,agent_id,d->>'kind',selected,d);
  else
    select * into activity from pv.agent_activity where id=selected and business=s.business for update;
    if not found then raise exception 'Activity unavailable.'; end if;
    if activity.paid_on is not null then raise exception 'This commission has already been marked paid.'; end if;
    if op='mark_paid' then
      if payment is null or activity.earned is null or activity.earned<=0 then raise exception 'Check the commission and payment reference.'; end if;
      if pv.day(d->>'date')<activity.day then raise exception 'Choose a payment date on or after the activity.'; end if;
      update pv.agent_activity set paid_on=pv.day(d->>'date'),paid_by=s.id,payment_ref=payment where id=selected;
    elsif op='correct_activity' then
      if nullif(btrim(d->>'reason'),'') is null then raise exception 'Enter a reason for the correction.'; end if;
      if agent_id is null or not exists(select from pv.agents where id=agent_id and business=s.business and active) then
        raise exception 'Choose an active marketer.';
      end if;
      update pv.agent_activity set agent=agent_id,earned=pv.money(d->>'earned'),mode='adjusted',rate=null where id=selected;
    else raise exception 'Unknown marketing operation.'; end if;
  end if;
exception when unique_violation then
  if op='agent' then raise exception 'A marketer already uses this phone number.'; end if;
  if op='mark_paid' then raise exception 'This payment reference is already recorded.'; end if;
  raise exception 'This activity is already recorded.';
end $$;

create function pv.marketing_report(s pv.staff,f jsonb) returns jsonb language plpgsql stable
set search_path=pg_catalog,pv as $$
declare start_day date:=coalesce(nullif(f->>'from','')::date,'2000-01-01');
  end_day date:=coalesce(nullif(f->>'to','')::date,pv.today());
  chosen uuid:=nullif(f->>'agent','')::uuid; first_row integer:=greatest(0,coalesce((f->>'page')::int,0))*25;
  result jsonb;
begin
  if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
  if end_day<start_day then raise exception 'Check the dates.'; end if;
  with activity as (
    select a.*,m.name as agent_name,t.name as recorder from pv.agent_activity a
      join pv.agents m on m.id=a.agent join pv.staff t on t.id=a.recorded_by
    where a.business=s.business and a.day between start_day and end_day and (chosen is null or a.agent=chosen)
  ), totals as (
    select m.id,m.name,m.phone,m.active,
      count(a.id) filter(where a.kind='group') as groups,
      count(a.id) filter(where a.kind='member') as members,
      count(a.id) filter(where a.kind='promotion') as promotions,
      count(a.id) filter(where a.kind='sale') as sales,
      coalesce(sum(a.value),0) as value,coalesce(sum(a.earned),0) as earned,
      coalesce(sum(a.earned) filter(where a.paid_on is not null),0) as paid,
      coalesce(sum(a.earned) filter(where a.paid_on is null),0) as due,
      count(a.id) filter(where a.earned is null) as unrated
    from pv.agents m left join activity a on a.agent=m.id
    where m.business=s.business and (chosen is null or m.id=chosen)
    group by m.id
  )
  select jsonb_build_object('rates',(select to_jsonb(r) from pv.marketing_rates r where r.business=s.business),
    'agents',coalesce((select jsonb_agg(t order by active desc,name) from totals t),'[]'),
    'options',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'name',m.name) order by m.name)
      from pv.agents m where m.business=s.business),'[]'),
    'total',(select count(*) from activity),
    'rows',coalesce((select jsonb_agg(x) from (select * from activity order by day desc,id limit 25 offset first_row) x),'[]'))
  into result;
  return result;
end $$;
revoke all on function pv.staff_change(pv.staff,text,jsonb),pv.credit_agent(pv.staff,uuid,text,uuid,jsonb),
 pv.marketing_save(pv.staff,text,jsonb,uuid),pv.marketing_report(pv.staff,jsonb) from public,anon,authenticated;

-- Preserve the existing role gates and transaction tokens. Refuse unexpected function versions.
do $install$
declare fn record; src text; hook text;
begin
  for fn in select * from pv_backup_015.functions loop
    src:=fn.definition;
    if fn.signature like 'public.pv_save%' then
      hook:='if operation in (''transfer'',''exit_member'',''delete_group'',''delete_member'') then';
      if strpos(src,hook)=0 then raise exception 'Install 014 before 015.'; end if;
      src:=replace(src,hook,$new$if operation in ('staff','delete_staff','edit_invite','delete_invite') then
    perform pv.staff_change(s,operation,data);
    return;
  elsif operation in ('agent','marketing_rates','promotion','credit_agent','mark_paid','correct_activity') then
    perform pv.marketing_save(s,operation,data,token);
    return;
  end if;
  if operation in ('transfer','exit_member','delete_group','delete_member') then$new$);
      src:=replace(src,'if edit is null then insert into pv.groups select (g).*;', $new$if edit is null then
      insert into pv.groups select (g).*;
      perform pv.credit_agent(s,nullif(d->>'agent','')::uuid,'group',g.id,d);$new$);
      src:=replace(src,'insert into pv.clients select (m).*;', $new$insert into pv.clients select (m).*;
      perform pv.credit_agent(s,nullif(d->>'agent','')::uuid,'member',m.id,d);$new$);
      src:=replace(src,'if edit is null then edit:=pv.submit(s,cl,''loan'',x);', $new$if nullif(d->>'agent','') is not null then
      if not pv.can(s,'record_marketing') or not exists(select from pv.agents where business=s.business
          and id=(d->>'agent')::uuid and active) then raise exception 'Check the selected marketer and permission.'; end if;
      x:=x||jsonb_build_object('agent',d->>'agent');
    end if;
    if edit is null then edit:=pv.submit(s,cl,'loan',x);$new$);
      if strpos(src,'pv.credit_agent(s')=0 or strpos(src,'Check the selected marketer')=0 or strpos(src,'member'',m.id,d')=0 then raise exception 'Unexpected registration routines.'; end if;
      -- The new staff handler replaces the older edit branch.
      if strpos(src,'elsif operation=''staff'' then')=0 or strpos(src,'elsif operation=''settings'' then')=0 then raise exception 'Unexpected staff routine.'; end if;
      src:=left(src,strpos(src,'elsif operation=''staff'' then')-1)||substr(src,strpos(src,'elsif operation=''settings'' then'));
    elsif fn.signature like 'pv.issue%' then
      hook:='insert into pv.loan_terms(loan,request) values(l,(d->>''application'')::uuid);';
      if strpos(src,hook)=0 then raise exception 'Unexpected loan issue routine.'; end if;
      src:=replace(src,hook,hook||$new$
    perform pv.credit_agent((select st from pv.staff st where st.id=auth.uid()),nullif(d->>'agent','')::uuid,'sale',l,d);$new$);
    elsif fn.signature like 'public.pv_desk%' then
      src:=replace(src,$old$'meeting_accounts',true$old$,$new$'meeting_accounts',true,'marketing',true,
      'agents',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) order by a.name)
        from pv.agents a where a.business=s.business and a.active and pv.can(s,'record_marketing')),'[]')$new$);
      src:=replace(src,$old$'record_savings','record_repayments','submit_orders'$old$,$new$'record_marketing','record_savings','record_repayments','submit_orders'$new$);
    elsif fn.signature like 'public.pv_list%' then
      src:=replace(src,'if section=''waiting'' then',$new$if section='marketing' then
    return pv.marketing_report(s,f);
  elsif section='waiting' then$new$);
      src:=replace(src,'where t.business=s.business) x;', $new$where t.business=s.business
        and not exists(select from pv.retired_staff h where h.employee=t.id)) x;$new$);
      src:=replace(src,'select g.*,o.name as officer_name,b.name as branch_name,', $new$select g.*,o.name as officer_name,b.name as branch_name,
      (select a.name from pv.agent_activity h join pv.agents a on a.id=h.agent where h.business=s.business and h.kind='group' and h.target=g.id) as marketer,$new$);
      src:=replace(src,'c.active,g.id as group_id,g.name as team,pv.funds', $new$c.active,g.id as group_id,g.name as team,
      (select a.name from pv.agent_activity h join pv.agents a on a.id=h.agent where h.business=s.business and h.kind='member' and h.target=c.id) as marketer,pv.funds$new$);
      src:=replace(src,'l.opening-l.balance as paid,pv.credit(l.id)', $new$l.opening-l.balance as paid,
        (select a.name from pv.agent_activity h join pv.agents a on a.id=h.agent where h.business=s.business and h.kind='sale' and h.target=l.id) as marketer,pv.credit(l.id)$new$);
      src:=replace(src,'t.active,u.email,b.name as branch_name', $new$t.active,t.branch,t.permissions,u.email,b.name as branch_name$new$);
      src:=replace(src,'where g.officer=t.id and g.active) as groups','where g.officer=t.id) as groups');
      if strpos(src,'retired_staff')=0 or strpos(src,'h.kind=''member''')=0 or strpos(src,'h.kind=''sale''')=0 or strpos(src,'h.kind=''group''')=0 then raise exception 'Unexpected staff or marketing list routine.'; end if;
    elsif fn.signature like 'public.pv_view%' then
      src:=replace(src,'where t.business=s.business and s.role=''admin'')', $new$where t.business=s.business and s.role='admin'
      and not exists(select from pv.retired_staff h where h.employee=t.id))$new$);
    elsif fn.signature like 'public.pv_action%' then
      src:=replace(src,'insert into pv.staff(business,id,name,role,branch)', $new$if exists(select from auth.users u join pv.staff st on st.id=u.id
      where lower(u.email)=lower(btrim(payload->>'email')) and st.business=s.business and
        exists(select from pv.retired_staff h where h.employee=st.id)) then
      if not exists(select from pv.branches where business=s.business and id=(payload->>'branch')::uuid)
        or coalesce(payload->>'role','') not in ('assistant','officer') then raise exception 'Choose the role and branch.'; end if;
      update pv.staff set active=true,name=btrim(payload->>'name'),role=payload->>'role',branch=(payload->>'branch')::uuid
        where business=s.business and id=(select u.id from auth.users u where lower(u.email)=lower(btrim(payload->>'email')) and u.email_confirmed_at is not null);
      if not found then raise exception 'The employee must confirm their email before linking this login.'; end if;
      delete from pv.retired_staff where employee in (select u.id from auth.users u where lower(u.email)=lower(btrim(payload->>'email')));
      return;
    end if;
    if exists(select from auth.users u join pv.staff st on st.id=u.id where lower(u.email)=lower(btrim(payload->>'email'))) then
      raise exception 'This login is already linked. Check Staff & Permissions.';
    end if;
    insert into pv.staff(business,id,name,role,branch)$new$);
      src:=replace(src,'from auth.users where lower(email)=lower(btrim(payload->>''email''))',
        'from auth.users where email_confirmed_at is not null and lower(email)=lower(btrim(payload->>''email''))');
    elsif fn.signature like 'public.pv_work%' then
      src:=replace(src,'insert into pv.invitations(ticket,business,branch,email,name,role)', $new$perform pg_advisory_xact_lock(hashtextextended(s.business::text||lower(btrim(data->>'email')),0));
    if exists(select from pv.invitations where business=s.business and email=lower(btrim(data->>'email')) and expires_at>now()) then
      raise exception 'An invitation is already pending. Copy the existing link or delete it first.';
    end if;
    insert into pv.invitations(ticket,business,branch,email,name,role)$new$);
    end if;
    if src=fn.definition then raise exception 'Unexpected routine %',fn.signature; end if;
    execute src;
  end loop;
end $install$;
do $verify$
declare t text; changed boolean;
begin
  foreach t in array array['businesses','staff','groups','clients','loans','entries','requests','events',
    'invitations','items','loan_terms'] loop
    execute format('select exists(select from pv.%1$I except all select from pv_backup_015.%1$I)
      or exists(select from pv_backup_015.%1$I except all select from pv.%1$I)',t) into changed;
    if changed then raise exception 'Existing % records changed. Installation stopped.',t; end if;
  end loop;
  if strpos(pg_get_functiondef('public.pv_save(text,jsonb,uuid)'::regprocedure),'pv.staff_change')=0
    or strpos(pg_get_functiondef('public.pv_desk(text,uuid,integer,text)'::regprocedure),'record_marketing')=0
    or strpos(pg_get_functiondef('public.pv_list(text,jsonb)'::regprocedure),'pv.marketing_report')=0
    or strpos(pg_get_functiondef('public.pv_view(uuid,text,integer)'::regprocedure),'retired_staff')=0 then
    raise exception 'Installation check failed.';
  end if;
end $verify$;
commit;
select a.*,'Verified' as records_unchanged,true as marketing_enabled,true as staff_management_enabled
from pv_backup_015.audit a;
