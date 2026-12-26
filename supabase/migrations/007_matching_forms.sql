begin;
-- Planet Victory 007: fuller forms, editing, admin immediate posting. Run once, after 005 and the 006 access fix.
-- Lending rules keep their current values. Existing balances are checked before anything is committed.
lock table pv.clients,pv.loans,pv.entries,pv.requests,pv.groups,pv.staff,pv.items,pv.vendors,pv.office,pv.preferences in share row exclusive mode;
create schema pv_backup_007;
revoke all on schema pv_backup_007 from public,anon,authenticated;
do $$ declare t text; begin
  foreach t in array array['clients','loans','entries','requests','groups','staff','items','vendors','office','preferences'] loop
    execute format('create table pv_backup_007.%I as table pv.%I',t,t);
    execute format('alter table pv_backup_007.%I enable row level security',t);
  end loop;
end $$;

-- New details on the existing tables.
create sequence pv.group_code start 1001;
create sequence pv.member_no start 1;
alter table pv.staff add phone text, add permissions jsonb not null default '{}';
alter table pv.groups add number integer check(number>0), add code text not null unique default nextval('pv.group_code')::text,
  add meeting_time time, add location text, add chairman_name text, add chairman_phone text, add secretary_name text,
  add secretary_phone text, add treasurer_name text, add treasurer_phone text,
  add officer uuid references pv.staff, add active boolean not null default true;
alter table pv.clients add national_id text, add date_of_birth date, add gender text, add email text, add address text,
  add town text, add occupation text, add employer text, add income numeric(14,2), add registered_on date,
  add active boolean not null default true;
create unique index clients_national_id on pv.clients(business,national_id);
create table pv.guarantors (
  client uuid not null references pv.clients, position integer not null check(position between 1 and 2),
  name text not null, national_id text not null, phone text not null, location text, relationship text,
  primary key(client,position)
);
alter table pv.items add category text, add cost numeric(14,2) check(cost>=0), add reorder_level integer not null default 5 check(reorder_level>=0);
alter table pv.vendors alter phone drop not null, add contact_person text, add email text, add location text, add supplies text, add notes text;
alter table pv.office add on_date date, add category text, add invoice text, add notes text, add expected numeric(14,2),
  add allocated uuid unique references pv.requests;
update pv.office set on_date=(created_at at time zone 'Africa/Nairobi')::date;
alter table pv.office alter on_date set default pv.today(), alter on_date set not null;
create table pv.purchase_lines (
  purchase uuid not null references pv.office, item uuid not null references pv.items,
  quantity integer not null check(quantity>0), cost numeric(14,2) not null check(cost>=0), batch text
);
create index on pv.purchase_lines(purchase);
create table pv.order_lines (
  request uuid not null references pv.requests, item uuid not null references pv.items,
  quantity integer not null check(quantity>0), primary key(request,item)
);
alter table pv.entries add paid_on date, add request uuid references pv.requests;
update pv.entries set paid_on=(created_at at time zone 'Africa/Nairobi')::date;
alter table pv.entries alter paid_on set default pv.today(), alter paid_on set not null;
create index on pv.entries(request);
alter table pv.requests drop constraint requests_status_check,
  add constraint requests_status_check check(status in ('pending','approved','rejected','reversed'));
alter table pv.preferences
  add registration_fee numeric(14,2) not null default 50 check(registration_fee>=0),
  add min_saving numeric(14,2) not null default 50 check(min_saving>=0),
  add interest_rate numeric(6,3) not null default 5 check(interest_rate between 0 and 100),
  add deposit_rate numeric(6,3) not null default 30 check(deposit_rate between 0 and 99),
  add fee_rate numeric(6,3) not null default 5 check(fee_rate between 0 and 100),
  add max_weeks integer not null default 48 check(max_weeks between 1 and 156),
  add max_loans integer not null default 3 check(max_loans between 1 and 20);
insert into pv.preferences(business) select id from pv.businesses on conflict do nothing;
create function pv.start_settings() returns trigger language plpgsql security definer set search_path=pg_catalog,pv as $$
begin insert into pv.preferences(business) values(new.id) on conflict do nothing; return new; end $$;
create trigger pv_start_settings after insert on pv.businesses for each row execute function pv.start_settings();
do $$ declare t text; begin
  foreach t in array array['guarantors','purchase_lines','order_lines'] loop
    execute format('alter table pv.%I enable row level security',t);
    execute format('revoke all on pv.%I from public,anon,authenticated',t);
  end loop;
end $$;

-- Shared rules.
create function pv.clean(d jsonb, allowed text[]) returns jsonb language sql immutable as $$
  select coalesce(jsonb_object_agg(key,nullif(btrim(value),'')),'{}') from jsonb_each_text(d) where key=any(allowed)
$$;
create function pv.day(v text) returns date language plpgsql stable set search_path=pg_catalog,pv as $$
declare r date:=coalesce(nullif(v,'')::date,pv.today());
begin
  if r>pv.today() then raise exception 'The date cannot be in the future.'; end if;
  return r;
end $$;
create function pv.can(s pv.staff, flag text) returns boolean language sql stable as $$
  select s.role='admin' or coalesce((s.permissions->>flag)::boolean,
    flag in ('record_savings','record_repayments') or (flag='submit_orders' and s.role='assistant'))
$$;
create function pv.quote(price numeric, weekly numeric, b uuid) returns jsonb language plpgsql stable set search_path=pg_catalog,pv as $$
declare p pv.preferences; interest numeric; deposit numeric; fee numeric; weeks integer;
begin
  select * into p from pv.preferences where business=b;
  if price<=0 or weekly<=0 then raise exception 'Price and weekly payment must be positive.'; end if;
  deposit:=round(price*p.deposit_rate/100,2);
  fee:=round(price*p.fee_rate/100,2);
  interest:=round(price*p.interest_rate/400*(price/weekly),2);
  weeks:=ceil((price+interest)/weekly);
  if weeks>p.max_weeks then raise exception 'Increase the weekly payment to fit within % weeks.',p.max_weeks; end if;
  return jsonb_build_object('price',price,'weekly',weekly,'interest',interest,'deposit',deposit,
    'fee',fee,'required',fee+deposit,'opening',price+interest-deposit,'weeks',weeks);
end $$;
drop function pv.post(uuid,uuid,text,numeric,text);
create function pv.post(c uuid, l uuid, a text, v numeric, label text, day date default null, req uuid default null)
returns void language sql as $$
  insert into pv.entries(client,loan,account,amount,note,actor,paid_on,request)
  select c,l,a,v,label,auth.uid(),coalesce(day,pv.today()),req where v<>0
$$;

-- Every request, from any screen, passes these checks.
create function pv.check_request() returns trigger language plpgsql security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; c pv.clients; p pv.preferences; l pv.loans; v numeric; room numeric; day date; wd integer;
begin
  select * into s from pv.staff where id=new.submitted_by;
  select * into c from pv.clients where id=new.client;
  select * into p from pv.preferences where business=c.business;
  if new.kind='loan' then
    if tg_op='INSERT' and not pv.can(s,'submit_orders') then raise exception 'You do not have permission to submit orders.'; end if;
    new.details:=new.details||pv.quote(pv.money(new.details->>'price'),pv.money(new.details->>'weekly'),c.business);
    return new;
  end if;
  v:=pv.money(new.details->>'amount');
  if v<=0 then raise exception 'Amount must be positive.'; end if;
  if new.kind='saving' then
    if not pv.can(s,'record_savings') then raise exception 'You do not have permission to record savings.'; end if;
    if v<p.min_saving and coalesce(new.details->>'source','meeting')='meeting' then
      raise exception 'Minimum meeting saving is KSh %.',p.min_saving; end if;
  elsif new.kind='payment' then
    if not pv.can(s,'record_repayments') then raise exception 'You do not have permission to record repayments.'; end if;
    select * into l from pv.loans where id=(new.details->>'loan')::uuid and client=c.id and balance>0;
    if not found then raise exception 'Select an active loan.'; end if;
    room:=(select sum(balance) from pv.loans where client=c.id and balance>0)-pv.funds(c.id,'excess')
      -(select coalesce(sum((details->>'amount')::numeric),0) from pv.requests where client=c.id and kind='payment' and status='pending');
    room:=greatest(0,least(room,l.balance));
    if v>room then raise exception 'Repayment for % is more than the KSh % still to pay. Record any extra as savings.',c.name,room; end if;
  end if;
  if new.details->>'source'='meeting' and new.details->>'meeting' is not null then
    day:=(new.details->>'meeting')::date;
    select weekday into wd from pv.groups where id=c.team;
    if extract(isodow from day)<>wd then
      raise exception 'This group meets on %. Choose a matching date.',(array['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'])[wd]; end if;
    if exists(select from pv.requests r where r.client=c.id and r.kind=new.kind and r.status in ('pending','approved')
      and r.details->>'source'='meeting' and r.details->>'meeting'=new.details->>'meeting'
      and r.details->>'loan' is not distinct from new.details->>'loan') then
      raise exception '% already has this % recorded for %.',c.name,case new.kind when 'saving' then 'saving' else 'repayment' end,to_char(day,'DD Mon YYYY'); end if;
  end if;
  return new;
end $$;
create trigger pv_check_request before insert or update of details on pv.requests for each row execute function pv.check_request();

create or replace function pv.issue(c uuid, d jsonb) returns void language plpgsql as $$
declare q jsonb; l uuid; day_no integer; first_day date; b uuid; p pv.preferences;
begin
  select business into b from pv.clients where id=c;
  select * into p from pv.preferences where business=b;
  -- Terms were calculated when the application was submitted or last edited.
  q:=case when d ? 'opening' then d else pv.quote(pv.money(d->>'price'),pv.money(d->>'weekly'),b) end;
  if (select count(*) from pv.loans where client=c and balance>0)>=p.max_loans then
    raise exception 'Client already has % active loans.',case p.max_loans when 3 then 'three' else p.max_loans::text end;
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
  values(b,c,btrim(d->>'item'),(q->>'price')::numeric,(q->>'interest')::numeric,
    (q->>'weekly')::numeric,first_day,(q->>'opening')::numeric,(q->>'opening')::numeric,pv.today())
  returning id into l;
  perform pv.post(c,l,'savings',-(q->>'fee')::numeric,'Processing fee');
  perform pv.post(c,l,'charges',(q->>'fee')::numeric,'Processing fee');
  perform pv.post(c,l,'savings',-(q->>'deposit')::numeric,'Item deposit');
  perform pv.post(c,l,'loan',(q->>'opening')::numeric,'Loan after deposit');
end $$;
create or replace function pv.approve(r pv.requests) returns void language plpgsql as $$
declare d jsonb:=r.details; c uuid:=r.client; v numeric; l pv.loans; paid numeric; day date; extra text;
begin
  if r.kind='loan' then
    perform pv.issue(c,d);
    return;
  end if;
  v:=pv.money(d->>'amount');
  if v<=0 then raise exception 'Amount must be positive.'; end if;
  day:=coalesce(d->>'meeting',d->>'date')::date;
  extra:=coalesce(' · '||nullif(btrim(d->>'ref'),''),'')||case when r.kind='charge' then '' else coalesce(' · '||nullif(btrim(d->>'note'),''),'') end;
  if r.kind='saving' then
    perform pv.post(c,null,'savings',v,case d->>'source' when 'shop' then 'Shop deposit' when 'mpesa' then 'M-Pesa savings' else 'Meeting savings' end||extra,day,r.id);
  elsif r.kind='charge' then
    if coalesce(btrim(d->>'note'),'')='' then raise exception 'Enter a charge description.'; end if;
    perform pv.post(c,null,'charges',v,btrim(d->>'note'),day,r.id);
  else
    select * into l from pv.loans where id=(d->>'loan')::uuid and client=c and balance>0;
    if not found then raise exception 'Select an active loan for this client.'; end if;
    paid:=least(v,pv.due(l));
    if paid>0 then
      update pv.loans set balance=balance-paid where id=l.id;
      perform pv.post(c,l.id,'loan',-paid,'Repayment'||extra,day,r.id);
    end if;
    if v>paid then
      perform pv.post(c,l.id,'excess',v-paid,'Advance payment'||extra,day,r.id);
      perform pv.settle(c);
    end if;
  end if;
end $$;
create or replace function pv.move_stock() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
declare x record;
begin
  if new.status='approved' and old.status='pending' then
    for x in select item,quantity from pv.order_lines where request=new.id
      union all select item,1 from pv.stock_orders where request=new.id order by 1 loop
      update pv.items set stock=stock-x.quantity where id=x.item and stock>=x.quantity
        and business=(select business from pv.clients where id=new.client);
      if not found then raise exception 'Not enough stock of %. Restock before approving.',(select name from pv.items where id=x.item); end if;
    end loop;
  end if;
  return new;
end $$;
-- One M-Pesa receipt cannot be used for both a remittance and a member account.
create function pv.check_match() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
begin
  if new.matched is not null and exists(select from pv.office where id=new.matched and allocated is not null) then
    raise exception 'This receipt is already posted to a member.'; end if;
  return new;
end $$;
create trigger pv_check_match before update of matched on pv.office for each row execute function pv.check_match();

-- Admin savings, repayments and charges post at once. Everyone else sends them for approval.
create function pv.submit(s pv.staff, c uuid, k text, d jsonb) returns uuid language plpgsql as $$
declare r pv.requests;
begin
  perform 1 from pv.clients cl join pv.groups g on g.id=cl.team
    where cl.id=c and cl.business=s.business and (s.branch is null or g.branch=s.branch) for update of cl;
  if not found then raise exception 'Client unavailable in your branch.'; end if;
  if s.role='admin' then perform pv.settle(c); end if;
  insert into pv.requests(client,kind,details,submitted_by) values(c,k,jsonb_strip_nulls(d),s.id) returning * into r;
  if s.role='admin' and k<>'loan' then
    perform pv.approve(r);
    update pv.requests set status='approved',decided_by=s.id,decided_at=now() where id=r.id;
  end if;
  return r.id;
end $$;
create function pv.expected(g uuid, day date) returns numeric language sql stable as $$
  select coalesce(sum((r.details->>'amount')::numeric),0) from pv.requests r join pv.clients c on c.id=r.client
  where c.team=g and r.kind in ('saving','payment') and r.status in ('pending','approved')
    and coalesce(r.details->>'source','meeting') not in ('shop','mpesa')
    and coalesce(r.details->>'meeting',r.details->>'date',(r.created_at at time zone 'Africa/Nairobi')::date::text)=day::text
$$;
create function pv.undo(r pv.requests) returns void language plpgsql as $$
declare v numeric:=(r.details->>'amount')::numeric; x record; part numeric; label text:='Reversed: ';
begin
  if not exists(select from pv.entries where request=r.id) then
    raise exception 'This was posted before the upgrade and cannot be reversed here.'; end if;
  if r.kind='saving' and pv.funds(r.client,'savings')<v then raise exception 'These savings have already been used.'; end if;
  if r.kind<>'payment' then
    insert into pv.entries(client,loan,account,amount,note,actor,request)
      select client,loan,account,-amount,label||note,auth.uid(),r.id from pv.entries where request=r.id;
    return;
  end if;
  for x in select loan,-amount as paid from pv.entries where request=r.id and account='loan' loop
    update pv.loans set balance=balance+x.paid where id=x.loan;
    perform pv.post(r.client,x.loan,'loan',x.paid,label||'Repayment',null,r.id);
    v:=v-x.paid;
  end loop;
  part:=least(v,pv.funds(r.client,'excess'));
  perform pv.post(r.client,null,'excess',-part,label||'Advance payment',null,r.id);
  v:=v-part;
  -- Advance money already applied to an instalment is put back on that loan, newest first.
  for x in select l.id,l.opening-l.balance as room,sum(-e.amount) as used from pv.entries e join pv.loans l on l.id=e.loan
    where e.client=r.client and e.account='loan' and e.note in ('Paid from excess',label||'Paid from excess') group by l.id order by max(e.id) desc loop
    exit when v<=0;
    part:=least(v,x.room,x.used);
    if part<=0 then continue; end if;
    update pv.loans set balance=balance+part where id=x.id;
    perform pv.post(r.client,x.id,'loan',part,label||'Paid from excess',null,r.id);
    v:=v-part;
  end loop;
  if v>0 then raise exception 'Reverse the later repayments first.'; end if;
  perform pv.settle(r.client);
end $$;

create function public.pv_save(operation text, data jsonb, token uuid)
returns void language plpgsql security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; d jsonb:=data; edit uuid; br uuid; tm uuid; cl uuid; g pv.groups; m pv.clients; i pv.items; w pv.vendors;
  o pv.office; r pv.requests; p pv.preferences; e pv.staff; x jsonb; n integer; qty integer; total numeric; v numeric; day date;
  names text; lines jsonb; why text; z record;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  insert into pv.events values(token,s.id,operation,data,now()) on conflict do nothing;
  if not found then
    if exists(select from pv.events ev where ev.id=token and ev.actor=s.id and ev.action=operation and ev.payload=data) then return; end if;
    raise exception 'Duplicate transaction ID.';
  end if;
  select * into p from pv.preferences where business=s.business;
  edit:=nullif(d->>'id','')::uuid;
  br:=coalesce(s.branch,nullif(d->>'branch','')::uuid);
  if br is not null and not exists(select from pv.branches where id=br and business=s.business) then raise exception 'Choose your branch.'; end if;
  tm:=nullif(d->>'team','')::uuid;
  if tm is not null then
    select gr.* into g from pv.groups gr join pv.branches b on b.id=gr.branch where gr.id=tm and b.business=s.business and (s.branch is null or gr.branch=s.branch);
    if not found then raise exception 'Choose a group in your branch.'; end if;
  end if;
  cl:=nullif(d->>'client','')::uuid;

  if operation='group' then
    if s.role='officer' then raise exception 'Groups are managed by the office.'; end if;
    if edit is not null then
      select gr.* into g from pv.groups gr join pv.branches b on b.id=gr.branch where gr.id=edit and b.business=s.business and (s.branch is null or gr.branch=s.branch) for update of gr;
      if not found then raise exception 'Group unavailable.'; end if;
    else
      if br is null then raise exception 'Choose a branch.'; end if;
      g:=null; g.id:=gen_random_uuid(); g.branch:=br; g.active:=true;
      loop
        g.code:=nextval('pv.group_code')::text;
        exit when not exists(select from pv.groups where code=g.code);
      end loop;
    end if;
    g:=jsonb_populate_record(g,pv.clean(d,array['name','weekday','number','meeting_time','location','chairman_name','chairman_phone',
      'secretary_name','secretary_phone','treasurer_name','treasurer_phone','officer','active']));
    if g.officer is not null and not exists(select from pv.staff where id=g.officer and business=s.business and branch=g.branch and active) then
      raise exception 'Choose an active officer in this branch.'; end if;
    if not g.active and exists(select from pv.loans l join pv.clients c on c.id=l.client where c.team=g.id and l.balance>0) then
      raise exception 'This group still has unpaid loans.'; end if;
    if edit is null then insert into pv.groups select (g).*;
    else update pv.groups set (name,weekday,number,meeting_time,location,chairman_name,chairman_phone,secretary_name,secretary_phone,treasurer_name,treasurer_phone,officer,active)
      =(g.name,g.weekday,g.number,g.meeting_time,g.location,g.chairman_name,g.chairman_phone,g.secretary_name,g.secretary_phone,g.treasurer_name,g.treasurer_phone,g.officer,g.active) where id=g.id;
    end if;

  elsif operation='member' then
    if s.role='assistant' then raise exception 'Members are registered by an officer or the super admin.'; end if;
    if edit is not null then
      select c.* into m from pv.clients c join pv.groups gr on gr.id=c.team where c.id=edit and c.business=s.business and (s.branch is null or gr.branch=s.branch) for update of c;
      if not found then raise exception 'Client unavailable in your branch.'; end if;
      if tm is not null and tm<>m.team and s.role<>'admin' then raise exception 'Only the super admin can move a member to another group.'; end if;
    else
      if tm is null then raise exception 'Choose a group.'; end if;
      if not g.active then raise exception 'This group is inactive.'; end if;
      m.id:=gen_random_uuid(); m.business:=s.business; m.active:=true; m.created_at:=now();
    end if;
    m:=jsonb_populate_record(m,pv.clean(d,array['name','reference','phone','national_id','date_of_birth','gender','email','address','town','occupation','employer','active']));
    m.team:=coalesce(tm,m.team);
    if d ? 'income' then m.income:=case when btrim(d->>'income')<>'' then pv.money(d->>'income') end; end if;
    m.registered_on:=case when edit is null or nullif(d->>'registered_on','') is not null then pv.day(d->>'registered_on') else m.registered_on end;
    if m.date_of_birth>pv.today() then raise exception 'Check the date of birth.'; end if;
    if m.name is null or m.phone is null then raise exception 'Enter the full name and phone.'; end if;
    if not m.active and exists(select from pv.loans where client=m.id and balance>0) then raise exception 'This member still has an unpaid loan.'; end if;
    while m.reference is null or (edit is null and coalesce(btrim(d->>'reference'),'')='' and exists(select from pv.clients where business=s.business and reference=m.reference)) loop
      m.reference:='M'||lpad(nextval('pv.member_no')::text,5,'0');
    end loop;
    if edit is null then
      if d->>'existing'='true' then
        if s.role<>'admin' then raise exception 'Only the super admin can add existing clients.'; end if;
      else
        if m.national_id is null then raise exception 'Enter the national ID number.'; end if;
        if jsonb_array_length(coalesce(d->'guarantors','[]'))=0 then raise exception 'Add at least one guarantor.'; end if;
        if p.registration_fee>0 and d->>'received' is distinct from 'true' then
          raise exception 'Confirm receipt of KSh % registration fee.',p.registration_fee; end if;
      end if;
      insert into pv.clients select (m).*;
      if d->>'existing' is distinct from 'true' then perform pv.post(m.id,null,'charges',p.registration_fee,'Registration fee',m.registered_on); end if;
    else update pv.clients set (team,name,reference,phone,national_id,date_of_birth,gender,email,address,town,occupation,employer,income,registered_on,active)
      =(m.team,m.name,m.reference,m.phone,m.national_id,m.date_of_birth,m.gender,m.email,m.address,m.town,m.occupation,m.employer,m.income,m.registered_on,m.active) where id=m.id;
    end if;
    if d ? 'guarantors' then
      delete from pv.guarantors where client=m.id;
      n:=0;
      for x in select value from jsonb_array_elements(d->'guarantors') loop
        n:=n+1;
        if n>2 or coalesce(btrim(x->>'name'),'')='' or coalesce(btrim(x->>'national_id'),'')='' or coalesce(btrim(x->>'phone'),'')='' then
          raise exception 'Each guarantor needs a name, national ID and phone.'; end if;
        insert into pv.guarantors values(m.id,n,btrim(x->>'name'),btrim(x->>'national_id'),btrim(x->>'phone'),nullif(btrim(x->>'location'),''),nullif(x->>'relationship',''));
      end loop;
    end if;

  elsif operation='item' then
    if not pv.can(s,'manage_inventory') then raise exception 'You do not have permission to manage inventory.'; end if;
    if edit is not null then
      select * into i from pv.items where id=edit and business=s.business and (s.branch is null or branch=s.branch) for update;
      if not found then raise exception 'Item unavailable.'; end if;
      if d->>'stock' is distinct from d->>'was' and i.stock<>(d->>'was')::int then raise exception 'Stock changed to % while you were editing. Refresh and try again.',i.stock; end if;
    else
      if br is null then raise exception 'Choose a branch.'; end if;
      i.id:=gen_random_uuid(); i.business:=s.business; i.branch:=br; i.stock:=0; i.reorder_level:=5;
    end if;
    i:=jsonb_populate_record(i,pv.clean(d,array['name','category','reorder_level']));
    i.price:=pv.money(d->>'price');
    if d ? 'cost' then i.cost:=case when btrim(d->>'cost')<>'' then pv.money(d->>'cost') end; end if;
    if edit is null or d->>'stock' is distinct from d->>'was' then i.stock:=coalesce(nullif(d->>'stock',''),'0')::int; end if;
    if edit is null then insert into pv.items select (i).*;
    else update pv.items set (name,category,price,cost,reorder_level,stock)=(i.name,i.category,i.price,i.cost,coalesce(i.reorder_level,5),i.stock) where id=i.id; end if;

  elsif operation='vendor' then
    if not pv.can(s,'manage_suppliers') then raise exception 'You do not have permission to manage suppliers.'; end if;
    if edit is not null then
      select * into w from pv.vendors where id=edit and business=s.business and (s.branch is null or branch=s.branch) for update;
      if not found then raise exception 'Supplier unavailable.'; end if;
    else
      if br is null then raise exception 'Choose a branch.'; end if;
      w.id:=gen_random_uuid(); w.business:=s.business; w.branch:=br;
    end if;
    w:=jsonb_populate_record(w,pv.clean(d,array['name','phone','contact_person','email','location','supplies','notes']));
    if edit is null then insert into pv.vendors select (w).*;
    else update pv.vendors set (name,phone,contact_person,email,location,supplies,notes)=(w.name,w.phone,w.contact_person,w.email,w.location,w.supplies,w.notes) where id=w.id; end if;

  elsif operation='purchase' then
    if not pv.can(s,'manage_suppliers') then raise exception 'You do not have permission to record purchases.'; end if;
    select * into w from pv.vendors where id=(d->>'vendor')::uuid and business=s.business and (s.branch is null or branch=s.branch);
    if not found then raise exception 'Choose a supplier.'; end if;
    if jsonb_typeof(d->'lines') is distinct from 'array' or jsonb_array_length(d->'lines') not between 1 and 50 then raise exception 'Add at least one item.'; end if;
    o.id:=gen_random_uuid(); total:=0; qty:=0; lines:='[]';
    for x in select value from jsonb_array_elements(d->'lines') loop
      n:=(x->>'quantity')::int; v:=pv.money(x->>'cost');
      if n is null or n<1 then raise exception 'Enter the quantity for each item.'; end if;
      if coalesce(x->>'item','')='' then
        insert into pv.items(business,branch,name,category,price,cost,stock) values(s.business,w.branch,btrim(x->>'name'),'Other',pv.money(x->>'price'),v,n) returning * into i;
      else
        update pv.items set stock=stock+n,cost=case when stock>0 and cost is not null then round((cost*stock+v*n)/(stock+n),2) else v end
          where id=(x->>'item')::uuid and business=s.business and branch=w.branch returning * into i;
        if not found then raise exception 'Choose items from the supplier’s branch.'; end if;
      end if;
      total:=total+n*v; qty:=qty+n;
      lines:=lines||jsonb_build_object('item',i.id,'name',i.name,'quantity',n,'cost',v,'batch',x->>'batch');
    end loop;
    if coalesce(btrim(d->>'amount'),'')<>'' then total:=pv.money(d->>'amount'); end if;
    if total<=0 then raise exception 'Enter the cost of the items.'; end if;
    select string_agg(l->>'name'||' (x'||(l->>'quantity')||')',', ') into names from jsonb_array_elements(lines) l;
    insert into pv.office(id,business,branch,kind,description,amount,vendor,quantity,actor,on_date,invoice,notes,item)
      values(o.id,s.business,w.branch,'purchase',names,total,w.id,qty,s.id,pv.day(d->>'date'),nullif(btrim(d->>'invoice'),''),nullif(btrim(d->>'notes'),''),
        case when jsonb_array_length(lines)=1 then (lines->0->>'item')::uuid end);
    insert into pv.purchase_lines select o.id,(l->>'item')::uuid,(l->>'quantity')::int,(l->>'cost')::numeric,nullif(btrim(l->>'batch'),'') from jsonb_array_elements(lines) l;

  elsif operation='expense' then
    if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
    names:=coalesce(nullif(btrim(d->>'name'),''),d->>'category');
    if edit is null then
      if br is null then raise exception 'Choose a branch.'; end if;
      insert into pv.office(business,branch,kind,description,amount,actor,on_date,category) values(s.business,br,'expense',names,pv.money(d->>'amount'),s.id,pv.day(d->>'date'),d->>'category');
    else
      update pv.office set description=names,amount=pv.money(d->>'amount'),on_date=pv.day(d->>'date'),category=d->>'category',branch=coalesce(br,branch)
        where id=edit and business=s.business and kind='expense';
      if not found then raise exception 'Expense unavailable.'; end if;
    end if;

  elsif operation in ('remittance','mpesa') then
    if operation='mpesa' and s.role<>'admin' then raise exception 'Super admin access required.'; end if;
    if tm is null or coalesce(btrim(d->>'ref'),'')='' then raise exception 'Enter a group and transaction code.'; end if;
    day:=pv.day(d->>'date');
    insert into pv.office(business,branch,kind,description,amount,ref,team,actor,on_date,notes,expected)
      values(s.business,g.branch,operation,upper(btrim(d->>'ref')),pv.money(d->>'amount'),upper(btrim(d->>'ref')),tm,s.id,day,nullif(btrim(d->>'notes'),''),
        case when operation='remittance' then pv.expected(tm,day) end);

  elsif operation='entry' then
    x:=jsonb_build_object('date',pv.day(d->>'date'),'note',nullif(btrim(d->>'note'),''));
    if coalesce(btrim(d->>'payment'),'') not in ('','0') then
      perform pv.submit(s,cl,'payment',x||jsonb_build_object('amount',pv.money(d->>'payment'),'loan',d->>'loan')); n:=1; end if;
    if coalesce(btrim(d->>'saving'),'') not in ('','0') then
      perform pv.submit(s,cl,'saving',x||jsonb_build_object('amount',pv.money(d->>'saving'),'source',coalesce(d->>'source','meeting'))); n:=1; end if;
    if n is null then raise exception 'Enter a repayment, a saving, or both.'; end if;
  elsif operation='charge' then
    if coalesce(btrim(d->>'note'),'')='' then raise exception 'Enter a charge description.'; end if;
    perform pv.submit(s,cl,'charge',jsonb_build_object('amount',pv.money(d->>'amount'),'note',btrim(d->>'note'),'date',pv.day(d->>'date')));
  elsif operation='sheet' then
    if tm is null then raise exception 'Choose a group.'; end if;
    perform 1 from pv.groups where id=tm for update;
    if jsonb_typeof(d->'rows') is distinct from 'array' or jsonb_array_length(d->'rows') not between 1 and 500 then raise exception 'Enter between 1 and 500 contributions.'; end if;
    day:=pv.day(d->>'meeting');
    insert into pv.sheets values(token,tm,s.id,day,now());
    for x in select value from jsonb_array_elements(d->'rows') order by value->>'client',value->>'kind' loop
      if not exists(select from pv.clients where id=(x->>'client')::uuid and team=tm) or coalesce(x->>'kind','') not in ('saving','payment') then raise exception 'Check the client and group.'; end if;
      insert into pv.sheet_lines values(token,pv.submit(s,(x->>'client')::uuid,x->>'kind',
        jsonb_build_object('amount',pv.money(x->>'amount'),'source','meeting','loan',x->>'loan','meeting',day)));
    end loop;

  elsif operation='order' then
    if edit is not null then
      if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
      select * into r from pv.requests where id=edit and kind='loan' and status='pending' for update;
      if not found then raise exception 'This order has already been decided.'; end if;
      cl:=r.client;
    end if;
    select c.* into m from pv.clients c join pv.groups gr on gr.id=c.team where c.id=cl and c.business=s.business and c.active and (s.branch is null or gr.branch=s.branch);
    if not found then raise exception 'Choose an active member in your branch.'; end if;
    select branch into br from pv.groups where id=m.team;
    x:=jsonb_build_object('weekly',pv.money(d->>'weekly'),'date',pv.day(d->>'date'),'note',nullif(btrim(d->>'note'),''));
    if jsonb_typeof(d->'items')='array' then
      if jsonb_array_length(d->'items') not between 1 and 20 then raise exception 'Choose at least one item.'; end if;
      total:=0; lines:='[]';
      for z in select it as product,sum((l->>'quantity')::int)::int as qty from jsonb_array_elements(d->'items') with ordinality as a(l,pos) join pv.items it on it.id=(l->>'item')::uuid
        where it.business=s.business and it.branch=br group by it order by min(pos) loop
        i:=z.product; qty:=z.qty;
        if coalesce(qty,0)<1 then raise exception 'Enter the quantity for each item.'; end if;
        if i.stock<qty then raise exception 'Only % of % in stock.',i.stock,i.name; end if;
        total:=total+i.price*qty;
        lines:=lines||jsonb_build_object('item',i.id,'name',i.name,'quantity',qty,'price',i.price);
      end loop;
      if jsonb_array_length(lines)<>(select count(distinct l->>'item') from jsonb_array_elements(d->'items') l) then raise exception 'Select available items in the client’s branch.'; end if;
      select string_agg(l->>'name'||case when (l->>'quantity')::int>1 then ' (x'||(l->>'quantity')||')' else '' end,', ') into names from jsonb_array_elements(lines) l;
      x:=x||jsonb_build_object('item',names,'price',total,'items',lines,'stock_order',true);
    else
      if coalesce(btrim(d->>'item'),'')='' then raise exception 'Enter the item name.'; end if;
      x:=x||jsonb_build_object('item',btrim(d->>'item'),'price',pv.money(d->>'price'));
    end if;
    if edit is null then edit:=pv.submit(s,cl,'loan',x);
    else
      update pv.requests set details=jsonb_strip_nulls(x) where id=edit;
      delete from pv.order_lines where request=edit;
      delete from pv.stock_orders where request=edit;
    end if;
    if lines is not null then insert into pv.order_lines select edit,(l->>'item')::uuid,(l->>'quantity')::int from jsonb_array_elements(lines) l; end if;

  elsif operation in ('approve','reject') then
    select * into r from pv.requests where id=edit and status='pending' for update;
    if not found then raise exception 'Request already decided or unavailable.'; end if;
    perform 1 from pv.clients c join pv.groups gr on gr.id=c.team where c.id=r.client and c.business=s.business and (s.branch is null or gr.branch=s.branch) for update of c;
    if not found then raise exception 'Request already decided or unavailable.'; end if;
    if s.role<>'admin' and (r.kind<>'loan' or not pv.can(s,'approve_orders')) then raise exception 'Only the super admin can decide this request.'; end if;
    if s.role<>'admin' and r.submitted_by=s.id then raise exception 'Another person must approve your own order.'; end if;
    if operation='approve' then perform pv.settle(r.client); perform pv.approve(r); end if;
    update pv.requests set status=case operation when 'approve' then 'approved' else 'rejected' end,decided_by=s.id,decided_at=now() where id=r.id;

  elsif s.role<>'admin' then raise exception 'Super admin access required.';
  elsif operation='reverse' then
    select rq.* into r from pv.requests rq join pv.clients c on c.id=rq.client where rq.id=edit and c.business=s.business
      and rq.status='approved' and rq.kind in ('saving','payment','charge') for update;
    if not found then raise exception 'This entry cannot be reversed.'; end if;
    if coalesce(btrim(d->>'reason'),'')='' then raise exception 'Enter the reason.'; end if;
    perform pv.undo(r);
    update pv.requests set status='reversed',decided_by=s.id,decided_at=now() where id=r.id;
    update pv.office set allocated=null where allocated=r.id;
  elsif operation='allocate' then
    select * into o from pv.office where id=edit and business=s.business and kind='mpesa' for update;
    if not found or o.allocated is not null or exists(select from pv.office where matched=o.id) then raise exception 'This receipt has already been used.'; end if;
    if not exists(select from pv.clients c join pv.groups gr on gr.id=c.team where c.id=cl and gr.branch=o.branch) then raise exception 'Choose a member in this branch.'; end if;
    if coalesce(d->>'kind','') not in ('saving','payment') then raise exception 'Choose savings or loan repayment.'; end if;
    update pv.office set allocated=pv.submit(s,cl,d->>'kind',jsonb_build_object('amount',o.amount,'source','mpesa','ref',o.ref,'date',o.on_date,
      'loan',case when d->>'kind'='payment' then d->>'loan' end)) where id=o.id;
  elsif operation='staff' then
    select * into e from pv.staff where id=edit and business=s.business for update;
    if not found then raise exception 'Employee unavailable.'; end if;
    if e.role='admin' then
      update pv.staff set name=btrim(d->>'name'),phone=nullif(btrim(d->>'phone'),'') where id=e.id;
    else
      if coalesce(d->>'role','') not in ('assistant','officer') or br is null then raise exception 'Choose the role and branch.'; end if;
      if (br<>e.branch or d->>'active'='false') and exists(select from pv.groups where officer=e.id and active) then
        raise exception 'Assign this employee’s groups to someone else first.'; end if;
      update pv.staff set name=btrim(d->>'name'),phone=nullif(btrim(d->>'phone'),''),role=d->>'role',branch=br,active=(d->>'active')::boolean,
        permissions=(select jsonb_object_agg(k,coalesce((d->'permissions'->>k)::boolean,false)) from unnest(array['record_savings','record_repayments',
          'submit_orders','approve_orders','view_reports','manage_inventory','manage_suppliers']) k) where id=e.id;
    end if;
  elsif operation='settings' then
    update pv.businesses set name=btrim(d->>'business_name') where id=s.business;
    update pv.preferences set contact=coalesce(btrim(d->>'contact'),''),paybill=coalesce(btrim(d->>'paybill'),''),
      registration_fee=pv.money(d->>'registration_fee'),min_saving=pv.money(d->>'min_saving'),interest_rate=(d->>'interest_rate')::numeric,
      deposit_rate=(d->>'deposit_rate')::numeric,fee_rate=(d->>'fee_rate')::numeric,max_weeks=(d->>'max_weeks')::int,max_loans=(d->>'max_loans')::int
      where business=s.business;
  else raise exception 'Unknown operation.';
  end if;
exception
  when unique_violation then
    get stacked diagnostics why=constraint_name;
    raise exception '%',case why
      when 'clients_business_reference_key' then 'Another member already uses this reference.'
      when 'clients_national_id' then 'A member with this national ID already exists.'
      when 'items_branch_name_key' then 'This branch already has an item with that name.'
      when 'vendors_branch_name_key' then 'This branch already has a supplier with that name.'
      when 'groups_branch_name_key' then 'This branch already has a group with that name.'
      when 'office_business_kind_ref_key' then 'This transaction code has already been recorded.'
      when 'businesses_name' then 'This business name is already registered.'
      else 'This record already exists.' end;
  when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'Check the details entered. A required value is missing or not valid.';
end $$;

create or replace function public.pv_desk(section text, team_id uuid default null, page_no integer default 0, term text default '')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; result jsonb; skips integer:=greatest(0,page_no)*30; boss boolean; costs boolean;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  boss:=s.role='admin' or pv.can(s,'view_reports');
  costs:=pv.can(s,'manage_inventory') or pv.can(s,'manage_suppliers');
  if (section in ('audit','accounting','settings','invitations') and s.role<>'admin') or (section in ('reports','expense') and not boss) then
    raise exception 'Super admin access required.'; end if;
  if section in ('suppliers','purchase') and not pv.can(s,'manage_suppliers') then raise exception 'Super admin access required.'; end if;
  if section='setup' then
    select jsonb_build_object('rules',(select to_jsonb(p) from pv.preferences p where business=s.business),
      'can',(select jsonb_object_agg(k,pv.can(s,k)) from unnest(array['record_savings','record_repayments','submit_orders','approve_orders','view_reports','manage_inventory','manage_suppliers']) k),
      'officers',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'branch',branch) order by name) from pv.staff
        where business=s.business and role='officer' and active and (s.branch is null or branch=s.branch)),'[]')) into result;
  elsif section='member' then
    if not exists(select from pv.clients c join pv.groups g on g.id=c.team where c.id=team_id and c.business=s.business and (s.branch is null or g.branch=s.branch)) then
      raise exception 'Client unavailable in your branch.'; end if;
    select jsonb_build_object('guarantors',coalesce((select jsonb_agg(g order by position) from pv.guarantors g where client=team_id),'[]'),
      'receipts',coalesce((select jsonb_agg(x) from (select r.id,r.kind,r.details,r.status,r.created_at,t.name as submitted,
        exists(select from pv.entries e where e.request=r.id) as reversible from pv.requests r join pv.staff t on t.id=r.submitted_by
        where r.client=team_id and r.kind<>'loan' order by r.created_at desc limit 20) x),'[]')) into result;
  elsif section='expected' then
    if not exists(select from pv.groups g join pv.branches b on b.id=g.branch where g.id=team_id and b.business=s.business and (s.branch is null or g.branch=s.branch)) then
      raise exception 'Group unavailable.'; end if;
    result:=to_jsonb(pv.expected(team_id,term::date));
  elsif section='invitations' then
    select coalesce(jsonb_agg(i order by expires_at desc),'[]') into result from pv.invitations i
      where business=s.business and expires_at>now();
  elsif section='sheet' then
    if not exists(select from pv.groups g join pv.branches b on b.id=g.branch where g.id=team_id
      and b.business=s.business and (s.branch is null or g.branch=s.branch)) then raise exception 'Group unavailable.'; end if;
    select coalesce(jsonb_agg(m order by name,id),'[]') into result from (
      select c.id,c.name,c.reference,pv.funds(c.id,'savings') as savings,
        coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'item',l.item,'weekly',l.weekly,'balance',l.balance,'due',pv.due(l)) order by l.first_due,l.id)
          from pv.loans l where l.client=c.id and l.balance>0),'[]') loans
      from pv.clients c where c.team=team_id and c.business=s.business and c.active
    ) m;
  elsif section in ('loans','arrears') then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select l.id,l.client,l.item,l.weekly,l.balance,l.first_due,pv.due(l) due,c.name,c.reference,g.name as team
      from pv.loans l join pv.clients c on c.id=l.client join pv.groups g on g.id=c.team
      where l.business=s.business and (s.branch is null or g.branch=s.branch) and l.balance>0
        and (section='loans' or pv.due(l)>0) and concat_ws(' ',c.name,c.reference,g.name,l.item) ilike '%'||term||'%'
      order by l.first_due,l.id limit 31 offset skips
    ) x;
  elsif section in ('savings','repayments','charges','excess') then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select e.client,e.note,e.amount,e.created_at,e.paid_on,c.name,c.reference,g.name team,l.item
      from pv.entries e join pv.clients c on c.id=e.client join pv.groups g on g.id=c.team
      left join pv.loans l on l.id=e.loan
      where c.business=s.business and (s.branch is null or g.branch=s.branch)
        and (case when section='repayments' then e.account='loan' and (e.amount<0 or e.note like 'Reversed:%') else e.account=section end)
        and concat_ws(' ',c.name,c.reference,g.name,e.note) ilike '%'||term||'%'
      order by e.id desc limit 31 offset skips
    ) x;
  elsif section='orders' then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select r.id,r.client,r.details,r.status,r.created_at,c.name,c.reference,g.name team
      from pv.requests r join pv.clients c on c.id=r.client join pv.groups g on g.id=c.team
      where r.kind='loan' and c.business=s.business and (s.branch is null or g.branch=s.branch)
        and concat_ws(' ',c.name,c.reference,g.name,r.details->>'item') ilike '%'||term||'%'
      order by r.created_at desc,r.id limit 31 offset skips
    ) x;
  elsif section='inventory' then
    select coalesce(jsonb_agg(case when costs then to_jsonb(x) else to_jsonb(x)-'cost' end),'[]') into result from (
      select * from pv.items where business=s.business and (s.branch is null or branch=s.branch) and concat_ws(' ',name,category) ilike '%'||term||'%'
      order by name,id limit 31 offset skips
    ) x;
  elsif section='suppliers' then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select * from pv.vendors where business=s.business and (s.branch is null or branch=s.branch) and concat_ws(' ',name,contact_person,supplies) ilike '%'||term||'%'
      order by name,id limit 31 offset skips
    ) x;
  elsif section in ('purchase','expense','mpesa','remittance') then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select o.*,g.name team_name,v.name supplier,coalesce(p.ref,m.ref) matched_ref,t.name recorded_by,ac.name allocated_name
      from pv.office o left join pv.groups g on g.id=o.team left join pv.vendors v on v.id=o.vendor join pv.staff t on t.id=o.actor
      left join pv.office p on p.id=o.matched left join pv.office m on m.matched=o.id
      left join pv.requests a on a.id=o.allocated left join pv.clients ac on ac.id=a.client
      where o.business=s.business and (s.branch is null or o.branch=s.branch) and o.kind=section
        and concat_ws(' ',o.description,o.category,o.invoice,o.notes,g.name,v.name,ac.name) ilike '%'||term||'%'
      order by o.on_date desc,o.created_at desc,o.id limit 31 offset skips
    ) x;
  elsif section='choices' then
    select jsonb_build_object('items',coalesce((select jsonb_agg(case when costs then to_jsonb(i) else to_jsonb(i)-'cost' end order by name) from pv.items i where business=s.business and (s.branch is null or branch=s.branch)),'[]'),
      'vendors',coalesce((select jsonb_agg(v order by name) from pv.vendors v where business=s.business and pv.can(s,'manage_suppliers') and (s.branch is null or branch=s.branch)),'[]'),
      'payments',coalesce((select jsonb_agg(p order by created_at desc) from pv.office p where business=s.business and s.role='admin' and kind='mpesa' and allocated is null
        and not exists(select from pv.office m where m.matched=p.id)),'[]')) into result;
  elsif section='audit' then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select e.action,e.created_at,t.name from pv.events e join pv.staff t on t.id=e.actor
      where t.business=s.business and concat_ws(' ',t.name,e.action) ilike '%'||term||'%'
      order by e.created_at desc,e.id limit 31 offset skips
    ) x;
  elsif section='settings' then
    select to_jsonb(p) into result from pv.preferences p where business=s.business;
  elsif section in ('dashboard','reports','accounting') then
    with clients as (select c.id,c.team from pv.clients c join pv.groups g on g.id=c.team
      where c.business=s.business and (s.branch is null or g.branch=s.branch)),
    totals as (select e.account,sum(e.amount) total from pv.entries e join clients c on c.id=e.client group by e.account)
    select jsonb_build_object('balances',coalesce((select jsonb_object_agg(account,total) from totals),'{}'),
      'repaid',coalesce((select -sum(e.amount) from pv.entries e join clients c on c.id=e.client where e.account='loan' and (e.amount<0 or e.note like 'Reversed:%')),0),
      'expenses',coalesce((select sum(amount) from pv.office where kind='expense' and business=s.business and s.role='admin'),0),
      'purchases',coalesce((select sum(amount) from pv.office where kind='purchase' and business=s.business and s.role='admin'),0),
      'groups',coalesce((select jsonb_agg(x order by name) from (
        select g.name,g.id,g.weekday,o.name officer,count(distinct c.id) members,coalesce(sum(l.balance),0) balance,coalesce(sum(pv.due(l)),0) due,
          coalesce(sum(least(l.weekly,l.balance)) filter(where l.first_due<=pv.today() and (pv.today()-l.first_due)%7=0),0) expected
        from pv.groups g join pv.branches b on b.id=g.branch left join pv.staff o on o.id=g.officer left join clients c on c.team=g.id
        left join pv.loans l on l.client=c.id and l.balance>0
        where b.business=s.business and (s.branch is null or b.id=s.branch) group by g.id,o.name
      ) x),'[]')) into result;
  else raise exception 'Unknown section.';
  end if;
  return result;
end $$;
revoke all on function public.pv_save(text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.pv_save(text,jsonb,uuid) to authenticated;

-- Stop everything unless each existing record still holds exactly what it held before.
do $verify$ declare t text; bad bigint; begin
  foreach t in array array['clients','loans','entries','requests','groups','staff','items','vendors','office'] loop
    execute format('select count(*) from pv_backup_007.%I b full join pv.%I n on n.id=b.id where b.id is null or n.id is null or not to_jsonb(n) @> to_jsonb(b)',t,t) into bad;
    if bad>0 then raise exception 'Check failed on %: % records differ. Nothing was changed.',t,bad; end if;
  end loop;
end $verify$;
commit;
select 'Verified' as existing_records,(select count(*) from pv.clients) members,(select count(*) from pv.loans) loans,
  (select coalesce(sum(balance),0) from pv.loans) outstanding,
  (select coalesce(sum(amount),0) from pv.entries where account='savings') savings,
  (select count(*) from pg_tables where schemaname='pv' and rowsecurity) protected_tables;
