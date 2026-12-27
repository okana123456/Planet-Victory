begin;
-- Planet Victory only. Run after 010. No existing loan or ledger row is edited.
lock table pv.loans,pv.entries,pv.requests in share row exclusive mode;
create schema pv_backup_011;
revoke all on schema pv_backup_011 from public,anon,authenticated;
create table pv_backup_011.audit as
select (select count(*) from pv.loans) loans,
       (select count(*) from pv.entries) entries,
       (select count(*) from pv.requests) requests,
       (select coalesce(sum(balance),0) from pv.loans) outstanding,
       (select coalesce(sum(amount),0) from pv.entries where account='savings') savings,
       (select coalesce(sum(amount),0) from pv.entries where account='charges') charges,
       (select coalesce(sum(amount),0) from pv.entries where account='excess') excess;
create table pv_backup_011.loans as table pv.loans;
create table pv_backup_011.entries as table pv.entries;
create table pv_backup_011.requests as table pv.requests;
create table pv_backup_011.functions as
select signature,pg_get_functiondef(signature::regprocedure) as definition
from unnest(array['pv.issue(uuid,jsonb)','pv.import_loans(jsonb)','public.pv_save(text,jsonb,uuid)',
                  'public.pv_desk(text,uuid,integer,text)']) signature;
do $secure$ declare tab text;
begin
  foreach tab in array array['audit','loans','entries','requests','functions'] loop
    execute format('alter table pv_backup_011.%I enable row level security',tab);
    execute format('revoke all on pv_backup_011.%I from public,anon,authenticated',tab);
  end loop;
  if to_regprocedure('public.pv_dashboard(jsonb)') is null or not exists(
      select from pv_backup_011.functions where signature='pv.issue(uuid,jsonb)' and definition like '%pv.quote%') then
    raise exception 'Expected Planet Victory 010. Stop and check the installed migrations.';
  end if;
end $secure$;

-- A carried balance starts today. Its original issue date does not replay missed weeks.
create or replace function pv.import_loans(rows jsonb) returns void language plpgsql as $$
declare row_data jsonb; c uuid; l uuid; v numeric; due_date date; original_date date;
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
    original_date:=pv.day(row_data->>'issued');
    due_date:=(row_data->>'nextDue')::date;
    if due_date<=pv.today() then raise exception 'Use the next future due date and include current arrears separately.'; end if;
    insert into pv.loans(business,client,item,weekly,first_due,opening,balance,legacy_ref,opening_arrears,issued)
    values((select business from pv.staff where id=auth.uid()),c,btrim(row_data->>'item'),pv.money(row_data->>'weekly'),due_date,v,v,
      btrim(row_data->>'ref'),pv.money(row_data->>'arrears'),original_date) returning id into l;
    perform pv.post(c,l,'loan',v,'Imported opening balance');
  end loop;
end $$;

-- Only the actual date entered at approval changes the weekly schedule.
create or replace function pv.issue(c uuid, d jsonb) returns void language plpgsql as $$
declare issued_on date:=pv.day(d->>'issued'); q jsonb; l uuid; day_no integer; first_day date; b uuid; p pv.preferences;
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
  if issued_on<pv.today() and (exists(
    select from (select sum(sum(amount)) over(order by paid_on) as available, paid_on
      from pv.entries where client=c and account='savings' group by paid_on) history
    where paid_on>=issued_on and available<(q->>'required')::numeric
  ) or (select coalesce(sum(amount),0) from pv.entries
    where client=c and account='savings' and paid_on<=issued_on)<(q->>'required')::numeric) then
    raise exception 'Insufficient savings on or after the issue date. Check the member’s savings history.';
  end if;
  first_day:=issued_on+1+((day_no-extract(isodow from issued_on)::int+6)%7);
  insert into pv.loans(business,client,item,price,interest,weekly,first_due,opening,balance,issued)
  values(b,c,btrim(d->>'item'),(q->>'price')::numeric,(q->>'interest')::numeric,
    (q->>'weekly')::numeric,first_day,(q->>'opening')::numeric,(q->>'opening')::numeric,issued_on)
  returning id into l;
  perform pv.post(c,l,'savings',-(q->>'fee')::numeric,'Processing fee',issued_on);
  perform pv.post(c,l,'charges',(q->>'fee')::numeric,'Processing fee',issued_on);
  perform pv.post(c,l,'savings',-(q->>'deposit')::numeric,'Item deposit',issued_on);
  perform pv.post(c,l,'loan',(q->>'opening')::numeric,'Loan after deposit',issued_on);
end $$;

do $install$
declare src text; before_line text; after_line text;
begin
  select definition into src from pv_backup_011.functions where signature='public.pv_save(text,jsonb,uuid)';
  before_line:='if operation=''approve'' then perform pv.settle(r.client); perform pv.approve(r); end if;';
  after_line:=$approval$if operation='approve' then
      if r.kind='loan' and nullif(d->>'issued','') is not null then
        if s.role<>'admin' then raise exception 'Only the super admin can choose a loan issue date.'; end if;
        r.details:=r.details||jsonb_build_object('issued',pv.day(d->>'issued'));
      end if;
      perform pv.settle(r.client);
      perform pv.approve(r);
    end if;$approval$;
  if strpos(src,before_line)=0 then raise exception 'Unexpected approval function. No changes applied.'; end if;
  execute replace(src,before_line,after_line);
  select definition into src from pv_backup_011.functions where signature='public.pv_desk(text,uuid,integer,text)';
  before_line:='select jsonb_build_object(''rules'',';
  if strpos(src,before_line)=0 then raise exception 'Unexpected setup function. No changes applied.'; end if;
  execute replace(src,before_line,'select jsonb_build_object(''loan_dates'',true,''rules'',');
end $install$;

do $verify$
begin
  if exists(select from pv.loans except select from pv_backup_011.loans) or
     exists(select from pv_backup_011.loans except select from pv.loans) or
     exists(select from pv.entries except select from pv_backup_011.entries) or
     exists(select from pv_backup_011.entries except select from pv.entries) or
     exists(select from pv.requests except select from pv_backup_011.requests) or
     exists(select from pv_backup_011.requests except select from pv.requests) then
    raise exception 'Existing records changed. Installation rolled back.';
  end if;
  if strpos(pg_get_functiondef('public.pv_desk(text,uuid,integer,text)'::regprocedure),'''loan_dates'',true')=0 or
     strpos(pg_get_functiondef('public.pv_save(text,jsonb,uuid)'::regprocedure),'pv.day(d->>''issued'')')=0 then
    raise exception 'Loan date controls were not installed.';
  end if;
end $verify$;
commit;
select a.*, 'Verified' as balances_unchanged, true as loan_dates_enabled from pv_backup_011.audit a;
