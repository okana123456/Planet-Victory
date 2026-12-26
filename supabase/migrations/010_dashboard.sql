begin;
-- Planet Victory 010: fuller admin and officer dashboards. Run once, after 009. No records change. It also corrects one label in Due & Arrears.
-- The total a loan should have been paid by a given day.
create function pv.scheduled(l pv.loans, day date) returns numeric language sql immutable as $$
  select least(l.opening,l.opening_arrears+case when day>=l.first_due then (1+(day-l.first_due)/7)*l.weekly else 0 end)
$$;
-- The instalment falling on a day. For today and later, money already paid in advance is taken off.
create function pv.instalment(l pv.loans, day date, paid_before numeric) returns numeric language sql stable as $$
  select case when day<l.first_due or (day-l.first_due)%7<>0 or day<l.issued then 0
    when day<pv.today() then pv.scheduled(l,day)-pv.scheduled(l,day-7)
    else greatest(0,pv.scheduled(l,day)-greatest(pv.scheduled(l,day-7),paid_before)) end
$$;
create function public.pv_dashboard(f jsonb default '{}')
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; result jsonb; td date:=pv.today(); d1 date; d2 date; ex date; i1 date; i2 date; ofc uuid;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  d1:=coalesce(nullif(f->>'from','')::date,'2000-01-01'); d2:=coalesce(nullif(f->>'to','')::date,'2999-12-31');
  ex:=coalesce(nullif(f->>'expected','')::date,td); ofc:=nullif(f->>'officer','')::uuid;
  i1:=coalesce(nullif(f->>'issued_from','')::date,'2000-01-01'); i2:=coalesce(nullif(f->>'issued_to','')::date,'2999-12-31');
  with teams as (select g.*,o.name as officer_name from pv.groups g join pv.branches b on b.id=g.branch left join pv.staff o on o.id=g.officer where b.business=s.business and pv.sees(s,g.branch,g.officer)),
  people as (select c.id,c.name,c.reference,c.phone,c.national_id,c.active,c.team,t.officer,t.officer_name,t.name as team_name from pv.clients c join teams t on t.id=c.team where c.business=s.business),
  moves as (select p.team,p.officer,e.paid_on,e.id,
      case when e.account='savings' and e.note not in ('Processing fee','Item deposit') then e.amount else 0 end as saved,
      case when e.account='loan' and (e.note like 'Repayment%' or e.note like 'Reversed:%') then -e.amount when e.account='excess' and (e.note like 'Advance payment%' or e.note like 'Reversed:%') then e.amount else 0 end as repaid,
      -- Each repayment carries its share of the loan's interest, so all of it is earned once the loan is cleared.
      case when e.account='loan' and e.note not in ('Loan after deposit','Imported opening balance') then -e.amount*coalesce(l.interest,0)/l.opening else 0 end as interest
    from pv.entries e join people p on p.id=e.client left join pv.loans l on l.id=e.loan),
  paid_today as (select e.loan,-sum(e.amount) as amount from pv.entries e where e.account='loan' and e.note not in ('Loan after deposit','Imported opening balance') and (e.created_at at time zone 'Africa/Nairobi')::date=td group by e.loan),
  book as (select l.id,l.client,l.item,l.weekly,l.balance,l.opening,l.issued,l.first_due,l.legacy_ref,pv.scheduled(l,td-1)>l.opening-l.balance as late,coalesce(l.price,l.opening) as value,p.name,p.reference,p.phone,p.national_id,p.team,p.team_name,p.officer,p.officer_name,pv.due(l) as due,
      pv.instalment(l,ex,l.opening-l.balance-coalesce(t.amount,0)) as expected,
      l.balance>0 and l.first_due<=td and (td-l.first_due)%7=0 as today,case when l.first_due>=td then l.first_due else l.first_due+((td-l.first_due+6)/7)*7 end as next_due
    from pv.loans l join people p on p.id=l.client left join paid_today t on t.loan=l.id),
  care as (select *,case when late then 'arrears' when today and due>0 then 'today' else 'week' end as bucket from book
    where balance>0 and (due>0 or next_due<=td+7) and issued between i1 and i2 and (ofc is null or officer=ofc)),
  period as (select coalesce(sum(saved),0) as saved,coalesce(sum(repaid),0) as repaid,round(coalesce(sum(interest),0),2) as interest from moves where paid_on between d1 and d2),
  asks as (select r.kind,r.submitted_by,r.created_at,(r.details->>'amount')::numeric as amount,r.status,p.officer from pv.requests r join people p on p.id=r.client)
  select to_jsonb(period)||jsonb_build_object(
    'saved_ever',(select coalesce(sum(saved),0) from moves),
    'savings_balance',(select coalesce(sum(e.amount),0) from pv.entries e join people p on p.id=e.client where e.account='savings'),
    'expected',(select coalesce(sum(expected),0) from book),'expected_loans',(select count(*) from book where expected>0),'expected_day',ex,
    'active',(select count(*) from book where balance>0),'outstanding',(select coalesce(sum(balance),0) from book),'due',(select coalesce(sum(due),0) from book),
    'members',(select count(*) from people),'eligible',(select count(*) from people p join pv.preferences z on z.business=s.business where p.active
      and not exists(select from book b where b.client=p.id and b.due>0) and (select count(*) from book b where b.client=p.id and b.balance>0)<z.max_loans),
    'groups',(select count(*) from teams),'groups_active',(select count(*) from teams where active),
    'issued',(select count(*) from book where legacy_ref is null and issued between d1 and d2),'issued_value',(select coalesce(sum(value),0) from book where legacy_ref is null and issued between d1 and d2),
    'issued_today',(select coalesce(sum(value),0) from book where legacy_ref is null and issued=td),
    'care',jsonb_build_object('total',(select count(*) from care),'rows',(select coalesce(jsonb_agg(x),'[]') from (select id,client,name,reference,phone,team_name as team,officer_name as officer,item,due,weekly,balance,next_due,bucket from care
      order by array_position(array['arrears','today','week'],bucket),next_due,due desc,name limit 10) x)),
    'mine',(select jsonb_build_object('savings',count(*) filter(where kind='saving'),'savings_amount',coalesce(sum(amount) filter(where kind='saving'),0),'repayments',count(*) filter(where kind='payment'),
      'repayments_amount',coalesce(sum(amount) filter(where kind='payment'),0)) from asks where status='pending' and submitted_by=s.id))
  ||case when s.role<>'officer' then '{}'::jsonb else jsonb_build_object(
    'my_groups',(select coalesce(jsonb_agg(x order by weekday,name),'[]') from (select t.id,t.name,t.weekday,t.meeting_time,(select count(*) from people p where p.team=t.id and p.active) as members,
        (select coalesce(sum(e.amount),0) from pv.entries e join people p on p.id=e.client where p.team=t.id and e.account='savings') as savings,
        coalesce((select sum(saved) from moves m where m.team=t.id and m.paid_on=td),0) as saved_today,coalesce((select sum(repaid) from moves m where m.team=t.id and m.paid_on=td),0) as repaid_today from teams t where t.active) x),
    'my_loans',(select coalesce(jsonb_agg(x),'[]') from (select id,client,name,reference,national_id,team_name as team,item,next_due,expected,value,balance,due from book where balance>0 order by (expected>0) desc,next_due,name,id limit 50) x)) end
  ||case when s.role<>'admin' then '{}'::jsonb else jsonb_build_object(
    'stock_items',(select count(*) from pv.items where business=s.business),'stock_value',(select coalesce(sum(stock*price),0) from pv.items where business=s.business),
    'officers',(select coalesce(jsonb_agg(x order by name),'[]') from (select t.name,(select count(*) from teams g where g.officer=t.id and g.active) as groups,b.loans,b.value,b.outstanding,b.due,e.expected,e.expected_loans,m.saved,m.repaid,b.issued_value,
        (select count(*) from asks a where a.kind='loan' and a.officer=t.id and (a.created_at at time zone 'Africa/Nairobi')::date=td) as orders_today
      from pv.staff t
      cross join lateral (select count(*) filter(where balance>0) as loans,coalesce(sum(value) filter(where balance>0),0) as value,coalesce(sum(balance),0) as outstanding,coalesce(sum(due),0) as due,
        coalesce(sum(value) filter(where legacy_ref is null and issued between d1 and d2),0) as issued_value from book where officer=t.id) b
      cross join lateral (select coalesce(sum(expected),0) as expected,count(*) filter(where expected>0) as expected_loans from book where officer=t.id) e
      cross join lateral (select coalesce(sum(saved),0) as saved,coalesce(sum(repaid),0) as repaid from moves where officer=t.id and paid_on between d1 and d2) m
      where t.business=s.business and t.role='officer' and t.active) x)) end into result from period;
  return result;
end $$;
-- An unpaid final instalment from an earlier week is in arrears, even on a meeting day.
do $fix$
declare src text:=pg_get_functiondef('public.pv_list(text,jsonb)'::regprocedure); old text:='when due>case when today then least(weekly,balance) else 0 end then ''arrears''';
begin
  if strpos(src,old)=0 then raise exception 'pv_list is not the version from 009. Nothing was changed.'; end if;
  execute replace(src,old,'when balance>0 and least(opening,opening_arrears+case when td>first_due then (1+(td-1-first_due)/7)*weekly else 0 end)>paid then ''arrears''');
end $fix$;
revoke all on function public.pv_dashboard(jsonb) from public,anon,authenticated;
grant execute on function public.pv_dashboard(jsonb) to authenticated;
commit;
select to_regprocedure('public.pv_dashboard(jsonb)') is not null as dashboard_installed;
