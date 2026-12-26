begin;
-- Audit and private backup of the affected records before the additive upgrade.
-- Run only in Planet Victory after 004_confirm_business.sql.
lock table pv.businesses,pv.staff,pv.branches,pv.groups,pv.clients,pv.loans,pv.entries,pv.requests,pv.events in share mode;
create schema pv_backup_005;
revoke all on schema pv_backup_005 from public,anon,authenticated;
do $backup$
declare t text;
begin
  foreach t in array array['businesses','staff','branches','groups','clients','loans','entries','requests','events'] loop
    execute format('create table pv_backup_005.%I as table pv.%I',t,t);
    execute format('alter table pv_backup_005.%I enable row level security',t);
    execute format('revoke all on pv_backup_005.%I from public,anon,authenticated',t);
  end loop;
end $backup$;
create table pv_backup_005.audit as
select (select count(*) from pv.businesses) businesses,(select count(*) from pv.staff) staff,
  (select count(*) from pv.clients) clients,(select count(*) from pv.loans) loans,
  (select count(*) from pv.entries) entries,(select coalesce(sum(balance),0) from pv.loans) outstanding,
  (select coalesce(sum(amount),0) from pv.entries where account='savings') savings,
  (select coalesce(sum(amount),0) from pv.entries where account='excess') excess,
  (select coalesce(sum(amount),0) from pv.entries where account='charges') charges;
alter table pv_backup_005.audit enable row level security;
revoke all on pv_backup_005.audit from public,anon,authenticated;

create table pv.items (
  id uuid primary key default gen_random_uuid(), business uuid not null references pv.businesses,
  branch uuid not null references pv.branches, name text not null check(btrim(name)<>''),
  price numeric(14,2) not null check(price>0), stock integer not null default 0 check(stock>=0),
  unique(branch,name)
);
create table pv.vendors (
  id uuid primary key default gen_random_uuid(), business uuid not null references pv.businesses,
  branch uuid not null references pv.branches, name text not null check(btrim(name)<>''),
  phone text not null, unique(branch,name)
);
create table pv.office (
  id uuid primary key default gen_random_uuid(), business uuid not null references pv.businesses,
  branch uuid not null references pv.branches, kind text not null check(kind in ('purchase','expense','remittance','mpesa')),
  description text not null check(btrim(description)<>''), amount numeric(14,2) not null check(amount>0),
  ref text, team uuid references pv.groups, item uuid references pv.items, vendor uuid references pv.vendors,
  quantity integer check(quantity>0), matched uuid unique references pv.office,
  actor uuid not null references pv.staff, created_at timestamptz not null default now(),
  unique(business,kind,ref)
);
create table pv.sheets (
  id uuid primary key, team uuid not null references pv.groups, actor uuid not null references pv.staff,
  meeting date not null, created_at timestamptz not null default now()
);
create table pv.sheet_lines (
  sheet uuid not null references pv.sheets, request uuid primary key references pv.requests
);
create table pv.stock_orders (
  request uuid primary key references pv.requests, item uuid not null references pv.items
);
create table pv.invitations (
  ticket uuid primary key, business uuid not null references pv.businesses,
  branch uuid not null references pv.branches, email text not null,
  name text not null check(btrim(name)<>''), role text not null check(role in ('assistant','officer')),
  expires_at timestamptz not null default now()+interval '48 hours'
);
create table pv.preferences (
  business uuid primary key references pv.businesses, paybill text not null default '',
  contact text not null default ''
);
do $secure$ declare t text;
begin
  foreach t in array array['items','vendors','office','sheets','sheet_lines','stock_orders','preferences','invitations'] loop
    execute format('alter table pv.%I enable row level security',t);
    execute format('revoke all on pv.%I from public,anon,authenticated',t);
  end loop;
end $secure$;
create index on pv.office(business,kind,created_at desc);
create index on pv.entries(created_at desc);
create index on pv.events(actor,created_at desc);
create index on pv.loans(business,first_due) where balance>0;
create index on pv.requests(client,created_at desc);

-- Reuse the existing approval transaction, including its savings, arrears and limit checks.
create function pv.move_stock() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
begin
  if new.status='approved' and old.status='pending' and exists(select from pv.stock_orders where request=new.id) then
    update pv.items set stock=stock-1 where id=(select item from pv.stock_orders where request=new.id)
      and stock>0 and business=(select business from pv.clients where id=new.client);
    if not found then raise exception 'Item out of stock. Restock before approving.'; end if;
  end if;
  return new;
end $$;
create trigger pv_stock_on_issue before update of status on pv.requests for each row execute function pv.move_stock();

create function pv.accept_invitation() returns trigger language plpgsql security definer set search_path=pg_catalog,pv as $$
declare invitation pv.invitations;
begin
  if new.raw_user_meta_data->>'pv_invitation' is null or exists(select from pv.staff where id=new.id) then return new; end if;
  select * into invitation from pv.invitations where ticket::text=new.raw_user_meta_data->>'pv_invitation'
    and email=lower(new.email) and expires_at>now() for update;
  if not found then return new; end if;
  insert into pv.staff(id,business,name,role,branch)
    values(new.id,invitation.business,invitation.name,invitation.role,invitation.branch);
  delete from pv.invitations where ticket=invitation.ticket;
  return new;
end $$;
revoke all on function pv.accept_invitation() from public,anon,authenticated;
create trigger pv_accept_invitation after insert or update of email_confirmed_at on auth.users
  for each row when (new.email_confirmed_at is not null) execute function pv.accept_invitation();

create function public.pv_work(operation text, data jsonb, token uuid)
returns void language plpgsql security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; br uuid; team_id uuid; c uuid; r uuid; item_id uuid; vendor_id uuid; product pv.items;
  amount numeric; qty integer; day_value date; entry jsonb; code text; label text; k text; match_id uuid;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  if operation='invite' and data ? 'password' then raise exception 'Do not send a password in an invitation.'; end if;
  insert into pv.events values(token,s.id,operation,data,now()) on conflict do nothing;
  if not found then
    if exists(select from pv.events e where id=token and actor=s.id and action=operation and payload=data) then return; end if;
    raise exception 'Duplicate transaction ID.';
  end if;
  if operation='settings' and s.role='admin' then
    insert into pv.preferences values(s.business,coalesce(btrim(data->>'paybill'),''),coalesce(btrim(data->>'contact'),''))
    on conflict(business) do update set paybill=excluded.paybill,contact=excluded.contact;
    return;
  end if;
  if operation='sheet' then
    team_id:=(data->>'team')::uuid;
    day_value:=(data->>'meeting')::date;
    if day_value is null or day_value>pv.today() then raise exception 'Choose a valid meeting date.'; end if;
    if not exists(select from pv.groups g join pv.branches b on b.id=g.branch where g.id=team_id
      and b.business=s.business and (s.branch is null or g.branch=s.branch)) then raise exception 'Group unavailable.'; end if;
    if jsonb_typeof(data->'rows') is distinct from 'array' or jsonb_array_length(data->'rows') not between 1 and 500 then
      raise exception 'Enter between 1 and 500 contributions.'; end if;
    insert into pv.sheets values(token,team_id,s.id,day_value,now());
    for entry in select value from jsonb_array_elements(data->'rows') order by value->>'client' loop
      c:=(entry->>'client')::uuid;
      k:=entry->>'kind';
      if k is null or k not in ('saving','payment') or not exists(select from pv.clients where id=c and team=team_id and business=s.business)
        then raise exception 'Check the client and group.'; end if;
      amount:=pv.money(entry->>'amount');
      if amount<=0 or (k='saving' and amount<50) then raise exception 'Minimum meeting saving is KSh 50. Payments must be positive.'; end if;
      if k='payment' and not exists(select from pv.loans where id=(entry->>'loan')::uuid and client=c and balance>0)
        then raise exception 'Choose an active loan.'; end if;
      insert into pv.requests(client,kind,details,submitted_by)
        values(c,k,jsonb_build_object('amount',amount,'source','meeting','loan',entry->>'loan','meeting',day_value),s.id) returning id into r;
      insert into pv.sheet_lines values(token,r);
    end loop;
    return;
  end if;
  if operation='order' then
    if s.role='officer' then raise exception 'Loan applications require an office assistant.'; end if;
    c:=(data->>'client')::uuid;
    select i.* into product from pv.items i join pv.groups g on g.branch=i.branch join pv.clients cl on cl.team=g.id
      where cl.id=c and cl.business=s.business and i.business=s.business and i.id=(data->>'item')::uuid
        and (s.branch is null or s.branch=i.branch) and i.stock>0;
    if not found then raise exception 'Select an available item in the client’s branch.'; end if;
    insert into pv.requests(client,kind,details,submitted_by)
      values(c,'loan',pv.quote(product.price,pv.money(data->>'weekly'))||jsonb_build_object('item',product.name,'stock_order',true),s.id)
      returning id into r;
    insert into pv.stock_orders values(r,product.id);
    return;
  end if;
  if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
  if operation='match' then
    select id into match_id from pv.office where id=(data->>'payment')::uuid and business=s.business and kind='mpesa' for update;
    if not found then raise exception 'Payment unavailable.'; end if;
    update pv.office m set matched=match_id from pv.office p where m.id=(data->>'remittance')::uuid
      and m.kind='remittance' and m.business=s.business and m.matched is null and p.id=match_id
      and p.branch=m.branch and p.team=m.team and p.amount=m.amount;
    if not found then raise exception 'Choose an unmatched remittance for the same group and amount.'; end if;
    return;
  end if;
  br:=(data->>'branch')::uuid;
  if not exists(select from pv.branches where id=br and business=s.business) then raise exception 'Choose your branch.'; end if;
  label:=btrim(data->>'name');
  if operation='invite' then
    if coalesce(btrim(data->>'email'),'')='' then raise exception 'Enter the employee email.'; end if;
    if exists(select from auth.users where lower(email)=lower(btrim(data->>'email'))) then
      raise exception 'This email has a login. Use Link existing login instead.';
    end if;
    insert into pv.invitations(ticket,business,branch,email,name,role)
      values(token,s.business,br,lower(btrim(data->>'email')),label,data->>'role');
  elsif operation='item' then
    insert into pv.items(business,branch,name,price,stock) values(s.business,br,label,pv.money(data->>'price'),(data->>'stock')::int);
  elsif operation='vendor' then
    insert into pv.vendors(business,branch,name,phone) values(s.business,br,label,btrim(data->>'phone'));
  elsif operation in ('purchase','expense','mpesa','remittance') then
    amount:=pv.money(data->>'amount');
    if operation='purchase' then
      item_id:=(data->>'item')::uuid;
      vendor_id:=(data->>'vendor')::uuid;
      qty:=(data->>'quantity')::int;
      if qty is null or qty<1 or not exists(select from pv.vendors where id=vendor_id and business=s.business and branch=br) then
        raise exception 'Choose a supplier in this branch and enter the quantity.'; end if;
      update pv.items set stock=stock+qty where business=s.business and id=item_id and branch=br returning name into label;
      if not found then raise exception 'Item unavailable.'; end if;
    elsif operation in ('mpesa','remittance') then
      team_id:=(data->>'team')::uuid;
      code:=upper(btrim(data->>'ref'));
      if coalesce(code,'')='' or not exists(select from pv.groups where id=team_id and branch=br) then
        raise exception 'Enter a group and transaction reference.'; end if;
      label:=code;
    end if;
    insert into pv.office(business,branch,kind,description,amount,ref,team,item,vendor,quantity,actor)
      values(s.business,br,operation,label,amount,code,team_id,item_id,vendor_id,qty,s.id);
  else raise exception 'Unknown operation.';
  end if;
end $$;

create function public.pv_desk(section text, team_id uuid default null, page_no integer default 0, term text default '')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; result jsonb; skips integer:=greatest(0,page_no)*30;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  if section in ('audit','accounting','reports','settings','suppliers','purchases','expenses') and s.role<>'admin' then
    raise exception 'Super admin access required.'; end if;
  if section='invitations' then
    if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
    select coalesce(jsonb_agg(i order by expires_at desc),'[]') into result from pv.invitations i
      where business=s.business and expires_at>now();
  elsif section='sheet' then
    if not exists(select from pv.groups g join pv.branches b on b.id=g.branch where g.id=team_id
      and b.business=s.business and (s.branch is null or g.branch=s.branch)) then raise exception 'Group unavailable.'; end if;
    select coalesce(jsonb_agg(m order by name,id),'[]') into result from (
      select c.id,c.name,c.reference,pv.funds(c.id,'savings') as savings,
        coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'item',l.item,'weekly',l.weekly,'balance',l.balance,'due',pv.due(l)))
          from pv.loans l where l.client=c.id and l.balance>0),'[]') loans
      from pv.clients c where c.team=team_id and c.business=s.business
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
      select e.client,e.note,e.amount,e.created_at,c.name,c.reference,g.name team,l.item
      from pv.entries e join pv.clients c on c.id=e.client join pv.groups g on g.id=c.team
      left join pv.loans l on l.id=e.loan
      where c.business=s.business and (s.branch is null or g.branch=s.branch)
        and (case when section='repayments' then e.account='loan' and e.amount<0 else e.account=section end)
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
    select coalesce(jsonb_agg(x),'[]') into result from (
      select * from pv.items where business=s.business and (s.branch is null or branch=s.branch) and name ilike '%'||term||'%'
      order by name,id limit 31 offset skips
    ) x;
  elsif section='suppliers' then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select * from pv.vendors where business=s.business and name ilike '%'||term||'%'
      order by name,id limit 31 offset skips
    ) x;
  elsif section in ('purchase','expense','mpesa','remittance') then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select o.*,g.name team_name,v.name supplier,coalesce(p.ref,m.ref) matched_ref
      from pv.office o left join pv.groups g on g.id=o.team left join pv.vendors v on v.id=o.vendor
      left join pv.office p on p.id=o.matched left join pv.office m on m.matched=o.id
      where o.business=s.business and (s.branch is null or o.branch=s.branch) and o.kind=section
        and concat_ws(' ',o.description,g.name,v.name) ilike '%'||term||'%'
      order by o.created_at desc,o.id limit 31 offset skips
    ) x;
  elsif section='choices' then
    select jsonb_build_object('items',coalesce((select jsonb_agg(i order by name) from pv.items i where business=s.business and (s.branch is null or branch=s.branch)),'[]'),
      'vendors',coalesce((select jsonb_agg(v order by name) from pv.vendors v where business=s.business and s.role='admin'),'[]'),
      'payments',coalesce((select jsonb_agg(p order by created_at desc) from pv.office p where business=s.business and s.role='admin' and kind='mpesa'
        and not exists(select from pv.office m where m.matched=p.id)),'[]')) into result;
  elsif section='audit' then
    select coalesce(jsonb_agg(x),'[]') into result from (
      select e.action,e.created_at,t.name from pv.events e join pv.staff t on t.id=e.actor
      where t.business=s.business and concat_ws(' ',t.name,e.action) ilike '%'||term||'%'
      order by e.created_at desc,e.id limit 31 offset skips
    ) x;
  elsif section='settings' then
    select coalesce((select to_jsonb(p) from pv.preferences p where business=s.business),'{}') into result;
  elsif section in ('dashboard','reports','accounting') then
    with clients as (select c.id,c.team from pv.clients c join pv.groups g on g.id=c.team
      where c.business=s.business and (s.branch is null or g.branch=s.branch)),
    totals as (select e.account,sum(e.amount) total from pv.entries e join clients c on c.id=e.client group by e.account)
    select jsonb_build_object('balances',coalesce((select jsonb_object_agg(account,total) from totals),'{}'),
      'repaid',coalesce((select -sum(e.amount) from pv.entries e join clients c on c.id=e.client where e.account='loan' and e.amount<0),0),
      'expenses',coalesce((select sum(amount) from pv.office where kind='expense' and business=s.business and s.role='admin'),0),
      'purchases',coalesce((select sum(amount) from pv.office where kind='purchase' and business=s.business and s.role='admin'),0),
      'groups',coalesce((select jsonb_agg(x order by name) from (
        select g.name,g.id,g.weekday,count(distinct c.id) members,coalesce(sum(l.balance),0) balance,coalesce(sum(pv.due(l)),0) due,
          coalesce(sum(least(l.weekly,l.balance)) filter(where l.first_due<=pv.today() and (pv.today()-l.first_due)%7=0),0) expected
        from pv.groups g join pv.branches b on b.id=g.branch left join clients c on c.team=g.id
        left join pv.loans l on l.client=c.id and l.balance>0
        where b.business=s.business and (s.branch is null or b.id=s.branch) group by g.id
      ) x),'[]')) into result;
  else raise exception 'Unknown section.';
  end if;
  return result;
end $$;
revoke all on function public.pv_desk(text,uuid,integer,text),public.pv_work(text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.pv_desk(text,uuid,integer,text),public.pv_work(text,jsonb,uuid) to authenticated;
do $verify$
begin
  if exists(select from pv.entries except select from pv_backup_005.entries) or
     exists(select from pv_backup_005.entries except select from pv.entries) or
     exists(select from pv.loans except select from pv_backup_005.loans) or
     exists(select from pv_backup_005.loans except select from pv.loans) then
    raise exception 'Financial verification failed. Transaction stopped.';
  end if;
end $verify$;
commit;
select a.*, 'Verified' as balances_unchanged, (select count(*) from pg_tables where schemaname='pv' and rowsecurity) protected_tables
from pv_backup_005.audit a;
