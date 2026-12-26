begin;
-- Planet Victory 009: one approvals list, quick inventory entry, and filtered tables for every tab. Run once, after 008.
-- No savings, loan or repayment records are changed.
alter table pv.office
  add status text not null default 'confirmed' check(status in ('pending','confirmed','rejected')),
  add decided_by uuid references pv.staff, add decided_at timestamptz, add reason text;
update pv.office o set status='pending' from pv.staff t
  where t.id=o.actor and o.kind='remittance' and o.matched is null and t.role<>'admin';

create function pv.start_remittance() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
begin
  if new.kind='remittance' and not exists(select from pv.staff where id=new.actor and role='admin') then new.status:='pending'; end if;
  return new;
end $$;
create trigger pv_start_remittance before insert on pv.office for each row execute function pv.start_remittance();
create or replace function pv.check_match() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
begin
  if new.matched is not null then
    if exists(select from pv.office where id=new.matched and allocated is not null) then
      raise exception 'This receipt is already posted to a member.'; end if;
    if new.status='rejected' then raise exception 'This remittance was rejected.'; end if;
    if new.status='pending' then new.status:='confirmed'; new.decided_by:=auth.uid(); new.decided_at:=now(); end if;
  end if;
  return new;
end $$;
-- The day a request belongs to: its meeting or transaction date, otherwise the day it was recorded.
create function pv.request_day(d jsonb, made timestamptz) returns date language sql stable as $$
  select coalesce(d->>'meeting',d->>'date',(made at time zone 'Africa/Nairobi')::date::text)::date
$$;

create function public.pv_do(operation text, data jsonb, token uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; x jsonb; o pv.office; i pv.items; v pv.vendors; br uuid; done integer:=0; skipped integer:=0; failed jsonb:='[]'; edit uuid;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  insert into pv.events values(token,s.id,operation,data,now()) on conflict do nothing;
  if not found then raise exception 'This was already submitted. Refresh to see the result.'; end if;
  edit:=nullif(data->>'id','')::uuid;
  if operation='approve_many' then
    if jsonb_typeof(data->'ids') is distinct from 'array' or jsonb_array_length(data->'ids') not between 1 and 200 then raise exception 'Select between 1 and 200 entries.'; end if;
    for x in select value from jsonb_array_elements(data->'ids') loop
      begin
        if exists(select from pv.requests where id=(x#>>'{}')::uuid and kind='loan') then raise exception 'Issue loans one at a time.'; end if;
        perform public.pv_save('approve',jsonb_build_object('id',x),gen_random_uuid());
        done:=done+1;
      exception when others then failed:=failed||jsonb_build_object('id',x,'message',sqlerrm);
      end;
    end loop;
    return jsonb_build_object('done',done,'failed',failed);
  elsif operation in ('confirm','decline') then
    if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
    select * into o from pv.office where id=edit and business=s.business and kind='remittance' and status='pending' for update;
    if not found then raise exception 'This remittance has already been decided.'; end if;
    if operation='decline' then
      if coalesce(btrim(data->>'reason'),'')='' then raise exception 'Enter the reason.'; end if;
      update pv.office set status='rejected',reason=btrim(data->>'reason'),ref=null,decided_by=s.id,decided_at=now() where id=o.id;
    elsif coalesce(data->>'payment','')<>'' then
      perform public.pv_work('match',jsonb_build_object('payment',data->>'payment','remittance',o.id),gen_random_uuid());
    else update pv.office set status='confirmed',decided_by=s.id,decided_at=now() where id=o.id;
    end if;
    return '{}';
  elsif operation in ('import_items','restock','delete_item') then
    if not pv.can(s,'manage_inventory') then raise exception 'You do not have permission to manage inventory.'; end if;
    if operation='import_items' then
      br:=coalesce(s.branch,nullif(data->>'branch','')::uuid);
      if br is null or not exists(select from pv.branches where id=br and business=s.business) then raise exception 'Choose a branch.'; end if;
      if jsonb_typeof(data->'rows') is distinct from 'array' or jsonb_array_length(data->'rows') not between 1 and 1000 then raise exception 'Import between 1 and 1,000 items at a time.'; end if;
      for x in select value from jsonb_array_elements(data->'rows') loop
        begin
          if coalesce(btrim(x->>'name'),'')='' then raise exception 'Item name is missing.'; end if;
          if exists(select from pv.items where branch=br and lower(name)=lower(btrim(x->>'name'))) then skipped:=skipped+1; continue; end if;
          if pv.money(x->>'price')<=0 then raise exception 'Loan price must be more than zero.'; end if;
          if coalesce(x->>'stock','0') !~ '^\d{1,7}$' or coalesce(x->>'reorder_level','5') !~ '^\d{1,7}$' then raise exception 'Quantity and reorder level must be whole numbers.'; end if;
          insert into pv.items(business,branch,name,category,price,cost,stock,reorder_level) values(s.business,br,btrim(x->>'name'),coalesce(nullif(btrim(x->>'category'),''),'Other'),
            pv.money(x->>'price'),case when coalesce(btrim(x->>'cost'),'')<>'' then pv.money(x->>'cost') end,coalesce(x->>'stock','0')::int,coalesce(x->>'reorder_level','5')::int);
          done:=done+1;
        exception when others then failed:=failed||jsonb_build_object('name',x->>'name','message',sqlerrm);
        end;
      end loop;
      return jsonb_build_object('done',done,'skipped',skipped,'failed',failed);
    end if;
    select * into i from pv.items where id=edit and business=s.business and (s.branch is null or branch=s.branch) for update;
    if not found then raise exception 'Item unavailable.'; end if;
    if operation='restock' then
      if coalesce(data->>'units','') !~ '^\d{1,7}$' or (data->>'units')::int<1 then raise exception 'Enter the number of units received.'; end if;
      update pv.items set stock=stock+(data->>'units')::int where id=i.id;
      return '{}';
    end if;
    begin delete from pv.items where id=i.id;
    exception when foreign_key_violation then raise exception '% has orders or purchases, so it cannot be deleted. Set its stock to 0 instead.',i.name; end;
    insert into pv.events values(gen_random_uuid(),s.id,'deleted_item_record',to_jsonb(i),now());
    return '{}';
  elsif operation='delete_vendor' then
    if not pv.can(s,'manage_suppliers') then raise exception 'You do not have permission to manage suppliers.'; end if;
    select * into v from pv.vendors where id=edit and business=s.business and (s.branch is null or branch=s.branch) for update;
    if not found then raise exception 'Supplier unavailable.'; end if;
    begin delete from pv.vendors where id=v.id;
    exception when foreign_key_violation then raise exception '% has purchases, so it cannot be deleted.',v.name; end;
    insert into pv.events values(gen_random_uuid(),s.id,'deleted_supplier_record',to_jsonb(v),now());
    return '{}';
  elsif operation='delete_expense' then
    if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
    delete from pv.office where id=edit and business=s.business and kind='expense' returning * into o;
    if not found then raise exception 'Expense unavailable.'; end if;
    insert into pv.events values(gen_random_uuid(),s.id,'deleted_expense_record',to_jsonb(o),now());
    return '{}';
  end if;
  raise exception 'Unknown operation.';
end $$;

-- One read-only source for every table: filters f = from, to, group, officer, status, search, page, all.
create function public.pv_list(section text, f jsonb default '{}')
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; result jsonb; d1 date; d2 date; gr uuid; ofc uuid; st text; q text; lim integer; skips integer; costs boolean; td date:=pv.today(); acct text;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  if (section in ('accounting','audit','staff') and s.role<>'admin') or (section='expense' and s.role<>'admin' and not pv.can(s,'view_reports'))
    or (section in ('suppliers','purchase') and not pv.can(s,'manage_suppliers'))
    or (section='orders' and not (pv.can(s,'submit_orders') or pv.can(s,'approve_orders')))
    or (section='inventory' and not (pv.can(s,'submit_orders') or pv.can(s,'manage_inventory') or pv.can(s,'manage_suppliers'))) then
    raise exception 'You do not have permission to open this page.'; end if;
  d1:=coalesce(nullif(f->>'from','')::date,'2000-01-01'); d2:=coalesce(nullif(f->>'to','')::date,'2999-12-31');
  gr:=nullif(f->>'group','')::uuid; ofc:=nullif(f->>'officer','')::uuid;
  st:=coalesce(nullif(f->>'status',''),'all');
  q:='%'||replace(replace(replace(coalesce(btrim(f->>'search'),''),'\','\\'),'%','\%'),'_','\_')||'%';
  lim:=case when f->>'all'='true' then 5000 else 25 end;
  skips:=case when f->>'all'='true' then 0 else greatest(0,coalesce((f->>'page')::int,0))*25 end;
  costs:=pv.can(s,'manage_inventory') or pv.can(s,'manage_suppliers');

  if section='waiting' then
    select jsonb_build_object('requests',(select coalesce(jsonb_object_agg(kind,n),'{}') from (select r.kind,count(*) n from pv.requests r join pv.clients c on c.id=r.client
        join pv.groups g on g.id=c.team where r.status='pending' and c.business=s.business and pv.sees(s,g.branch,g.officer) group by r.kind) x),
      'remittance',(select count(*) from pv.office o join pv.groups g on g.id=o.team where o.kind='remittance' and o.status='pending' and o.business=s.business and pv.sees(s,g.branch,g.officer))) into result;
  elsif section='approvals' then
    with base as (
      select r.id,r.kind,pv.request_day(r.details,r.created_at) as day,c.name,c.reference,g.name as team,r.details,(case when r.kind='loan' then r.details->>'price' else r.details->>'amount' end)::numeric as amount,
        l.item as loan_item,t.name as submitted,r.submitted_by,r.created_at,r.client,null::numeric as expected,pv.funds(c.id,'savings') as savings
      from pv.requests r join pv.clients c on c.id=r.client join pv.groups g on g.id=c.team join pv.staff t on t.id=r.submitted_by left join pv.loans l on l.id::text=r.details->>'loan'
      where r.status='pending' and c.business=s.business and pv.sees(s,g.branch,g.officer) and (gr is null or g.id=gr) and (ofc is null or r.submitted_by=ofc) and concat_ws(' ',c.name,c.reference,g.name,t.name) ilike q
      union all
      select o.id,'remittance',o.on_date,g.name,o.ref,g.name,jsonb_build_object('note',o.notes,'team',o.team),o.amount,null,t.name,o.actor,o.created_at,null,o.expected,null
      from pv.office o join pv.groups g on g.id=o.team join pv.staff t on t.id=o.actor
      where o.kind='remittance' and o.status='pending' and o.business=s.business and pv.sees(s,g.branch,g.officer) and (gr is null or g.id=gr) and (ofc is null or o.actor=ofc) and concat_ws(' ',g.name,o.ref,t.name) ilike q
    ) select jsonb_build_object('rows',coalesce((select jsonb_agg(x order by created_at,id) from (select * from base where st in ('all',kind) order by created_at,id limit case when lim=25 then 50 else lim end offset skips*2) x),'[]'),
        'total',(select count(*) from base where st in ('all',kind)),'amount',(select coalesce(sum(amount),0) from base where st in ('all',kind)),
        'counts',(select coalesce(jsonb_object_agg(kind,n),'{}') from (select kind,count(*) n from base group by kind) k)) into result;
  elsif section='groups' then
    with base as (select g.*,o.name as officer_name,b.name as branch_name,(select count(*) from pv.clients c where c.team=g.id and c.active) as members,
        (select coalesce(sum(e.amount),0) from pv.entries e join pv.clients c on c.id=e.client where c.team=g.id and e.account='savings') as savings
      from pv.groups g join pv.branches b on b.id=g.branch left join pv.staff o on o.id=g.officer
      where b.business=s.business and pv.sees(s,g.branch,g.officer) and (ofc is null or g.officer=ofc) and (st='all' or g.active=(st='active'))
        and concat_ws(' ',g.name,g.code,g.number,g.chairman_name,g.secretary_name,g.treasurer_name,o.name) ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by weekday,number nulls last,name,id limit lim offset skips) x),'[]'),'total',(select count(*) from base),'amount',(select coalesce(sum(savings),0) from base)) into result;
  elsif section='members' then
    with base as (select c.id,c.name,c.phone,c.reference,c.national_id,c.active,g.name as team,pv.funds(c.id,'savings') as savings,l.balance,l.due,l.items,
        case when not c.active then 'Inactive' when l.due>0 then 'In arrears' when l.loans>=p.max_loans then 'Loan limit reached' else 'Eligible' end as standing
      from pv.clients c join pv.groups g on g.id=c.team join pv.preferences p on p.business=c.business
      cross join lateral (select coalesce(sum(z.balance),0) balance,coalesce(sum(pv.due(z)),0) due,count(*) loans,string_agg(z.item,', ' order by z.first_due) items from pv.loans z where z.client=c.id and z.balance>0) l
      where c.business=s.business and pv.sees(s,g.branch,g.officer) and (gr is null or g.id=gr) and (ofc is null or g.officer=ofc) and (st='all' or c.active=(st='active'))
        and concat_ws(' ',c.name,c.phone,c.reference,c.national_id,g.name) ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by name,id limit lim offset skips) x),'[]'),'total',(select count(*) from base),
      'amount',(select coalesce(sum(savings),0) from base),'balance',(select coalesce(sum(balance),0) from base)) into result;
  elsif section in ('savings','repayments') then
    with base as (select r.id,r.client,pv.request_day(r.details,r.created_at) as day,c.name,c.reference,c.national_id,g.name as team,(r.details->>'amount')::numeric as amount,r.status,
        coalesce(r.details->>'source','') as source,r.details->>'note' as note,r.details->>'ref' as ref,l.item,t.name as recorded_by,r.created_at
      from pv.requests r join pv.clients c on c.id=r.client join pv.groups g on g.id=c.team join pv.staff t on t.id=r.submitted_by left join pv.loans l on l.id::text=r.details->>'loan'
      where r.kind=case section when 'savings' then 'saving' else 'payment' end and c.business=s.business and pv.sees(s,g.branch,g.officer) and (gr is null or g.id=gr)
        and (ofc is null or r.submitted_by=ofc) and (st='all' or r.status=st) and pv.request_day(r.details,r.created_at) between d1 and d2 and concat_ws(' ',c.name,c.reference,c.national_id,g.name,t.name) ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by day desc,created_at desc,id limit lim offset skips) x),'[]'),'total',(select count(*) from base),
      'amount',(select coalesce(sum(amount),0) from base where status='approved'),'waiting',(select coalesce(sum(amount),0) from base where status='pending')) into result;
  elsif section in ('excess','charges') then
    acct:=section;
    with base as (select e.id,e.client,e.paid_on as day,c.name,c.reference,g.name as team,e.note,e.amount,t.name as recorded_by from pv.entries e join pv.clients c on c.id=e.client join pv.groups g on g.id=c.team left join pv.staff t on t.id=e.actor
      where e.account=acct and c.business=s.business and pv.sees(s,g.branch,g.officer) and (gr is null or g.id=gr) and (ofc is null or g.officer=ofc) and e.paid_on between d1 and d2 and concat_ws(' ',c.name,c.reference,g.name,e.note) ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by id desc limit lim offset skips) x),'[]'),'total',(select count(*) from base),'amount',(select coalesce(sum(amount),0) from base)) into result;
  elsif section in ('loans','arrears') then
    with book as (select l.id,l.client,c.name,c.phone,c.reference,c.national_id,g.name as team,o.name as officer,l.item,l.price,l.interest,l.weekly,l.first_due,l.issued,l.opening,l.balance,l.opening-l.balance as paid,l.legacy_ref,l.opening_arrears,pv.due(l) as due,
        l.first_due<=td and (td-l.first_due)%7=0 and l.balance>0 as today,
        case when l.first_due>=td then l.first_due else l.first_due+((td-l.first_due+6)/7)*7 end as next_due
      from pv.loans l join pv.clients c on c.id=l.client join pv.groups g on g.id=c.team left join pv.staff o on o.id=g.officer
      where l.business=s.business and pv.sees(s,g.branch,g.officer) and (gr is null or g.id=gr) and (ofc is null or g.officer=ofc) and l.issued between d1 and d2 and concat_ws(' ',c.name,c.phone,c.reference,c.national_id,g.name,l.item,o.name) ilike q),
    marked as (select *,case when balance=0 then 'completed' when due>case when today then least(weekly,balance) else 0 end then 'arrears' when today and due>0 then 'today' when next_due<=td+7 then 'week' else 'track' end as bucket from book),
    base as (select * from marked where case when section='loans' then st='all' or (st='active' and balance>0) or (st='completed' and balance=0) else balance>0 and (st='all' or bucket=st) end)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by case when section='loans' then issued end desc,next_due,name,id limit lim offset skips) x),'[]'),'total',(select count(*) from base),
      'amount',(select coalesce(sum(balance),0) from base),'due',(select coalesce(sum(due),0) from base),'counts',(select coalesce(jsonb_object_agg(bucket,n),'{}') from (select bucket,count(*) n from marked group by bucket) k)) into result;
  elsif section='orders' then
    with base as (select r.id,r.client,r.details,r.status,r.created_at,pv.request_day(r.details,r.created_at) as day,c.name,c.reference,g.name as team,t.name as recorded_by,(r.details->>'price')::numeric as amount
      from pv.requests r join pv.clients c on c.id=r.client join pv.groups g on g.id=c.team join pv.staff t on t.id=r.submitted_by
      where r.kind='loan' and c.business=s.business and pv.sees(s,g.branch,g.officer) and (gr is null or g.id=gr) and (ofc is null or r.submitted_by=ofc) and (st='all' or r.status=st)
        and pv.request_day(r.details,r.created_at) between d1 and d2 and concat_ws(' ',c.name,c.reference,g.name,r.details->>'item',t.name) ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by created_at desc,id limit lim offset skips) x),'[]'),'total',(select count(*) from base),'amount',(select coalesce(sum(amount),0) from base)) into result;
  elsif section='inventory' then
    with base as (select i.*,b.name as branch_name from pv.items i join pv.branches b on b.id=i.branch where i.business=s.business and (s.branch is null or i.branch=s.branch)
        and (st='all' or st=case when i.stock=0 then 'out' when i.stock<=i.reorder_level then 'low' else 'in' end) and concat_ws(' ',i.name,i.category,b.name) ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(case when costs then to_jsonb(x) else to_jsonb(x)-'cost' end) from (select * from base order by name,id limit lim offset skips) x),'[]'),'total',(select count(*) from base),
      'units',(select coalesce(sum(stock),0) from base),'amount',(select coalesce(sum(stock*price),0) from base),'cost',case when costs then (select coalesce(sum(stock*cost),0) from base) end) into result;
  elsif section='suppliers' then
    with base as (select v.*,b.name as branch_name from pv.vendors v join pv.branches b on b.id=v.branch where v.business=s.business and (s.branch is null or v.branch=s.branch) and concat_ws(' ',v.name,v.contact_person,v.phone,v.location,v.supplies) ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by name,id limit lim offset skips) x),'[]'),'total',(select count(*) from base)) into result;
  elsif section in ('purchase','expense','mpesa','remittance') then
    with base as (select o.*,g.name as team_name,g.code,v.name as supplier,b.name as branch_name,t.name as recorded_by,coalesce(p.ref,m.ref) as matched_ref,ac.name as allocated_name,
        case when section='purchase' then (select jsonb_agg(jsonb_build_object('name',z.name,'quantity',z.quantity,'cost',z.cost,'price',z.price,'batch',z.batch)) from (
          select i.name,pl.quantity,pl.cost,i.price,pl.batch from pv.purchase_lines pl join pv.items i on i.id=pl.item where pl.purchase=o.id
          union all select i.name,o.quantity,round(o.amount/o.quantity,2),i.price,null from pv.items i where i.id=o.item and not exists(select from pv.purchase_lines where purchase=o.id)) z) end as lines
      from pv.office o join pv.branches b on b.id=o.branch join pv.staff t on t.id=o.actor left join pv.groups g on g.id=o.team left join pv.vendors v on v.id=o.vendor
      left join pv.office p on p.id=o.matched left join pv.office m on m.matched=o.id left join pv.requests a on a.id=o.allocated left join pv.clients ac on ac.id=a.client
      where o.kind=section and o.business=s.business and (s.branch is null or o.branch=s.branch) and (s.role<>'officer' or o.team is null or g.officer=s.id) and (gr is null or o.team=gr) and (ofc is null or o.actor=ofc) and o.on_date between d1 and d2
        and (st='all' or (section='remittance' and o.status=st) or (section='expense' and o.category=st) or (section='mpesa' and (st='used')=(o.allocated is not null or m.id is not null)))
        and concat_ws(' ',o.description,o.category,o.invoice,o.notes,o.ref,g.name,g.code,v.name,ac.name,t.name) ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by on_date desc,created_at desc,id limit lim offset skips) x),'[]'),'total',(select count(*) from base),
      'amount',(select coalesce(sum(amount),0) from base where status<>'rejected'),'units',(select coalesce(sum(quantity),0) from base),
      'sales',(select coalesce(sum((z->>'quantity')::numeric*(z->>'price')::numeric),0) from base cross join lateral jsonb_array_elements(coalesce(lines,'[]')) z)) into result;
  elsif section='audit' then
    with base as (select e.id,e.action,e.created_at,t.name,coalesce(c.name,e.payload->>'name',e.payload->>'ref',e.payload->>'email',e.payload->>'reason','') as detail from pv.events e join pv.staff t on t.id=e.actor left join pv.clients c on c.id::text=e.payload->>'client'
      where t.business=s.business and (ofc is null or e.actor=ofc) and (e.created_at at time zone 'Africa/Nairobi')::date between d1 and d2 and concat_ws(' ',t.name,replace(e.action,'_',' '),c.name,e.payload->>'name') ilike q)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(x) from (select * from base order by created_at desc,id limit lim offset skips) x),'[]'),'total',(select count(*) from base)) into result;
  elsif section='staff' then
    select jsonb_build_object('rows',coalesce(jsonb_agg(x order by (role='admin') desc,name),'[]'),'total',count(*)) into result from (select t.id,t.name,t.phone,t.role,t.active,u.email,b.name as branch_name,(select count(*) from pv.groups g where g.officer=t.id and g.active) as groups
      from pv.staff t join auth.users u on u.id=t.id left join pv.branches b on b.id=t.branch where t.business=s.business) x;
  elsif section in ('dashboard','accounting') then
    with people as (select c.id,c.team,g.name as group_name,g.officer from pv.clients c join pv.groups g on g.id=c.team where c.business=s.business and pv.sees(s,g.branch,g.officer)),
    -- Money received from members, less anything reversed. Fees and deposits taken from savings are shown apart.
    cash as (select p.id,p.team,p.group_name,p.officer,e.paid_on,
        case when e.account='savings' and e.note not in ('Processing fee','Item deposit') then e.amount else 0 end as saved,
        case when e.account='loan' and (e.note like 'Repayment%' or e.note like 'Reversed:%') then -e.amount when e.account='excess' and (e.note like 'Advance payment%' or e.note like 'Reversed:%') then e.amount else 0 end as repaid,
        case when e.account='charges' and e.note='Registration fee' then e.amount else 0 end as registration,
        case when e.account='charges' and e.note='Processing fee' then e.amount else 0 end as fees,
        case when e.account='charges' and e.note not in ('Registration fee','Processing fee') then e.amount else 0 end as charges,
        case when e.account='savings' and e.note='Item deposit' then -e.amount else 0 end as deposits
      from pv.entries e join people p on p.id=e.client where e.paid_on between d1 and d2),
    book as (select l.*,p.officer,p.team,pv.due(l) as due_now from pv.loans l join people p on p.id=l.client),
    goods as (select sum(ol.quantity*i.cost) as cost from pv.order_lines ol join pv.items i on i.id=ol.item join pv.requests r on r.id=ol.request join people p on p.id=r.client where r.status='approved' and (r.decided_at at time zone 'Africa/Nairobi')::date between d1 and d2)
    select (select jsonb_build_object('saved',coalesce(sum(saved),0),'repaid',coalesce(sum(repaid),0),'registration',coalesce(sum(registration),0),'fees',coalesce(sum(fees),0),'charges',coalesce(sum(charges),0),'deposits',coalesce(sum(deposits),0)) from cash)
      ||(select jsonb_build_object('issued',count(*),'issued_value',coalesce(sum(price),0),'issued_interest',coalesce(sum(interest),0)) from book where legacy_ref is null and issued between d1 and d2)
      ||(select jsonb_build_object('active',count(*),'outstanding',coalesce(sum(balance),0),'due',coalesce(sum(due_now),0),
          'expected',coalesce(sum(least(weekly,balance)) filter(where first_due<=td and (td-first_due)%7=0),0),'expected_loans',count(*) filter(where first_due<=td and (td-first_due)%7=0)) from book where balance>0)
      ||jsonb_build_object('members',(select count(*) from people),'groups',(select count(*) from pv.groups g join pv.branches b on b.id=g.branch where b.business=s.business and pv.sees(s,g.branch,g.officer)),
        'savings_balance',(select coalesce(sum(e.amount),0) from pv.entries e join people p on p.id=e.client where e.account='savings'),'excess_balance',(select coalesce(sum(e.amount),0) from pv.entries e join people p on p.id=e.client where e.account='excess'),
        'by_group',(select coalesce(jsonb_agg(x order by total desc,name),'[]') from (select group_name as name,sum(saved) as savings,sum(repaid) as repayments,sum(saved+repaid) as total from cash group by team,group_name having sum(saved+repaid)<>0) x))
      ||case when s.role<>'admin' then '{}'::jsonb else
        (select jsonb_build_object('purchases',coalesce(sum(amount) filter(where kind='purchase'),0),'expenses',coalesce(sum(amount) filter(where kind='expense'),0),
          'remitted',coalesce(sum(amount) filter(where kind='remittance' and status='confirmed'),0),'remit_waiting',coalesce(sum(amount) filter(where kind='remittance' and status='pending'),0)) from pv.office where business=s.business and on_date between d1 and d2)
        ||(select jsonb_build_object('stock_items',count(*),'stock_cost',coalesce(sum(stock*cost),0),'stock_value',coalesce(sum(stock*price),0)) from pv.items where business=s.business)
        ||jsonb_build_object('goods_cost',(select coalesce(cost,0) from goods),'officers',(select coalesce(jsonb_agg(x order by name),'[]') from (select t.name,(select count(*) from pv.groups g where g.officer=t.id and g.active) as groups,
            k.loans,k.outstanding,k.due,k.expected,c.saved,c.repaid from pv.staff t
            cross join lateral (select count(*) loans,coalesce(sum(balance),0) outstanding,coalesce(sum(due_now),0) due,coalesce(sum(least(weekly,balance)) filter(where first_due<=td and (td-first_due)%7=0),0) expected from book where officer=t.id and balance>0) k
            cross join lateral (select coalesce(sum(saved),0) saved,coalesce(sum(repaid),0) repaid from cash where officer=t.id) c
          where t.business=s.business and t.role='officer' and t.active) x)) end into result;
  else raise exception 'Unknown section.';
  end if;
  return result;
end $$;
revoke all on function public.pv_do(text,jsonb,uuid),public.pv_list(text,jsonb) from public,anon,authenticated;
grant execute on function public.pv_do(text,jsonb,uuid),public.pv_list(text,jsonb) to authenticated;
commit;
select to_regprocedure('public.pv_list(text,jsonb)') is not null as new_tabs_installed,
  (select count(*) from pv.requests where status='pending') as requests_waiting,
  (select count(*) from pv.office where kind='remittance' and status='pending') as remittances_waiting;
