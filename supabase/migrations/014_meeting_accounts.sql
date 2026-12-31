begin;
-- Planet Victoria 014. Run once after 013. No historical transactions are rewritten.
lock table pv.businesses,pv.staff,pv.branches,pv.groups,pv.clients,pv.loans,pv.entries,pv.requests,
 pv.events,pv.items,pv.office,pv.preferences,pv.sheets,pv.sheet_lines,pv.guarantors in share row exclusive mode;
create schema pv_backup_014;
revoke all on schema pv_backup_014 from public,anon,authenticated;
create table pv_backup_014.audit as
select (select count(*) from pv.groups) groups,(select count(*) from pv.clients) members,
 (select count(*) from pv.loans) loans,(select count(*) from pv.requests) requests,
 (select count(*) from pv.entries) entries,(select coalesce(sum(balance),0) from pv.loans) outstanding,
 (select coalesce(sum(amount),0) from pv.entries where account='savings') savings,
 (select coalesce(sum(amount),0) from pv.entries where account='excess') excess,
 (select coalesce(sum(amount),0) from pv.entries where account='charges') charges,
 (select count(*) from pv.requests where kind='loan' and status='pending') pending_loans;
create table pv_backup_014.functions as
select signature,pg_get_functiondef(signature::regprocedure) definition from unnest(array[
 'pv.quote(numeric,numeric,uuid)','pv.issue(uuid,jsonb)','pv.check_request()','pv.approve(pv.requests)',
 'pv.settle(uuid)','pv.undo(pv.requests)','pv.submit(pv.staff,uuid,text,jsonb)','pv.can(pv.staff,text)',
 'public.pv_save(text,jsonb,uuid)','public.pv_action(text,jsonb,uuid)','public.pv_work(text,jsonb,uuid)',
 'public.pv_desk(text,uuid,integer,text)','public.pv_list(text,jsonb)','public.pv_dashboard(jsonb)']) signature;
do $backup$
declare t text;
begin
  if to_regprocedure('public.pv_receipt(uuid)') is null then raise exception 'Install 013 first.'; end if;
  foreach t in array array['businesses','staff','branches','groups','clients','loans','entries','requests','events',
    'items','office','preferences','sheets','sheet_lines','guarantors','functions','audit'] loop
    if t not in ('functions','audit') then execute format('create table pv_backup_014.%I as table pv.%I',t,t); end if;
    execute format('alter table pv_backup_014.%I enable row level security',t);
    execute format('revoke all on pv_backup_014.%I from public,anon,authenticated',t);
  end loop;
  if exists(select from pv.loans l where l.balance is distinct from
      (select sum(amount) from pv.entries where loan=l.id and account='loan')) then
    raise exception 'A loan balance differs from its ledger. Review before installing.';
  end if;
  if exists(select from pv.entries where account='excess' group by client,loan having sum(amount)<0)
     or exists(select from pv.entries where account='excess' and loan is null group by client having sum(amount)<>0) then
    raise exception 'Existing excess needs allocation by loan before installation.';
  end if;
  if exists(select from pv.groups g join pv.branches b on b.id=g.branch where g.number is not null
     group by b.business,g.number having count(*)>1) then raise exception 'Review duplicate group numbers first.'; end if;
  if exists(select from pv.clients group by business,pv.name_key(reference) having count(*)>1) then
    raise exception 'Duplicate member numbers require review.';
  end if;
end $backup$;

create table pv.loan_terms (
  loan uuid primary key references pv.loans, request uuid unique not null references pv.requests
);
alter table pv.loan_terms enable row level security;
revoke all on pv.loan_terms from public,anon,authenticated;
create unique index pv_member_number_key on pv.clients(business,pv.name_key(reference));
create index pv_loan_credit on pv.entries(loan) where account='excess';
create function pv.credit(l uuid) returns numeric language sql stable set search_path=pg_catalog,pv as $$
  select coalesce(sum(amount),0) from pv.entries where loan=l and account='excess'
$$;
create function pv.loan_number(l uuid) returns text language sql immutable strict as $$
  select 'L-'||upper(left(replace(l::text,'-',''),12))
$$;
create unique index pv_loan_number_key on pv.loans(business,pv.loan_number(id));
create function pv.receipt_guard() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
declare b uuid; ref text:=pv.name_key(new.details->>'ref');
begin
  if new.kind not in ('payment','saving') or coalesce(ref,'')='' or coalesce(new.details->>'source','') not in ('meeting','contribution') then return new; end if;
  select business into b from pv.clients where id=new.client;
  perform pg_advisory_xact_lock(hashtextextended(b::text||ref,0));
  if exists(select from pv.requests r join pv.clients c on c.id=r.client where c.business=b
    and r.status in ('pending','approved') and r.details->>'source' in ('meeting','contribution') and pv.name_key(r.details->>'ref')=ref
    and (r.details->>'source'='contribution' or new.details->>'source'='contribution' or r.client<>new.client or (r.kind=new.kind and (r.details->>'sheet' is distinct from new.details->>'sheet'
      or new.details->>'sheet' is null or r.details->>'loan' is not distinct from new.details->>'loan'))
      or r.details->>'meeting' is distinct from new.details->>'meeting')) then
    raise exception 'This receipt number has already been used. Check the original receipt.';
  end if;
  return new;
end $$;
create trigger pv_receipt_guard before insert on pv.requests for each row execute function pv.receipt_guard();
create index pv_meeting_receipt on pv.requests(pv.name_key(details->>'ref')) where details->>'source' in ('meeting','contribution');

-- Four weeks per month. The term is the input and the instalment is the result.
create function pv.term_quote(price numeric, weeks integer, b uuid) returns jsonb language plpgsql stable
set search_path=pg_catalog,pv as $$
declare p pv.preferences; interest numeric; deposit numeric; fee numeric; total numeric; weekly numeric;
begin
  select * into p from pv.preferences where business=b;
  if price is null or price<=0 then raise exception 'Enter a positive principal.'; end if;
  if weeks is null or weeks not between 1 and p.max_weeks then
    raise exception 'Choose a loan term between 1 and % weeks.',p.max_weeks;
  end if;
  deposit:=round(price*p.deposit_rate/100,2);
  fee:=round(price*p.fee_rate/100,2);
  interest:=round(price*p.interest_rate*weeks/400,2);
  total:=price+interest+fee;
  weekly:=ceil(total*100/weeks)/100;
  if weekly*(weeks-1)>=total then raise exception 'Choose a shorter term for this amount.'; end if;
  return jsonb_build_object('price',price,'weekly',weekly,'interest',interest,'deposit',deposit,
    'monthly_rate',p.interest_rate,'fee',fee,'required',deposit,'opening',total,'weeks',weeks,
    'financed_fee',true,'term_based',true);
end $$;
-- Older callers supply a weekly budget. Find the shortest whole term within it.
create or replace function pv.quote(price numeric, weekly numeric, b uuid) returns jsonb language plpgsql stable
set search_path=pg_catalog,pv as $$
declare p pv.preferences; weeks integer; q jsonb;
begin
  select * into p from pv.preferences where business=b;
  if price<=0 or weekly<=0 then raise exception 'Principal and weekly payment must be positive.'; end if;
  for weeks in 1..p.max_weeks loop
    if round(price*p.interest_rate*weeks/400,2)+price+round(price*p.fee_rate/100,2)<=weekly*weeks then
      q:=pv.term_quote(price,weeks,b);
      return q;
    end if;
  end loop;
  raise exception 'Increase the weekly payment to fit within % weeks.',p.max_weeks;
end $$;
revoke all on function pv.term_quote(numeric,integer,uuid) from public,anon,authenticated;
create or replace function pv.settle(c uuid) returns void language plpgsql set search_path=pg_catalog,pv as $$
declare l pv.loans; paid numeric;
begin
  perform 1 from pv.clients where id=c for update;
  for l in select * from pv.loans where client=c and balance>0 and pv.due(loans)>0 order by first_due,id loop
    paid:=least(pv.credit(l.id),pv.due(l));
    if paid<=0 then continue; end if;
    update pv.loans set balance=balance-paid where id=l.id;
    perform pv.post(c,l.id,'excess',-paid,'Applied to instalment');
    perform pv.post(c,l.id,'loan',-paid,'Paid from excess');
  end loop;
end $$;
create or replace function pv.undo(r pv.requests) returns void language plpgsql set search_path=pg_catalog,pv as $$
declare v numeric:=(r.details->>'amount')::numeric; l uuid; paid numeric; advance numeric;
begin
  perform 1 from pv.clients where id=r.client for update;
  if not exists(select from pv.entries where request=r.id) then raise exception 'This entry predates the upgrade.'; end if;
  if r.kind='saving' and pv.funds(r.client,'savings')<v then raise exception 'These savings have already been used.'; end if;
  if r.kind<>'payment' then
    insert into pv.entries(client,loan,account,amount,note,actor,request)
      select client,loan,account,-amount,'Reversed: '||note,auth.uid(),r.id from pv.entries where request=r.id;
    return;
  end if;
  l:=(r.details->>'loan')::uuid;
  select coalesce(sum(-amount) filter(where account='loan'),0),coalesce(sum(amount) filter(where account='excess'),0)
    into paid,advance from pv.entries where request=r.id and loan=l;
  if paid+advance<>v or advance>pv.credit(l) then
    raise exception 'This payment has already been used. Review the loan history before reversing it.';
  end if;
  update pv.loans set balance=balance+paid where id=l and client=r.client and balance+paid<=opening;
  if not found then raise exception 'Check the original loan before reversing this payment.'; end if;
  perform pv.post(r.client,l,'loan',paid,'Reversed: Repayment',null,r.id);
  perform pv.post(r.client,l,'excess',-advance,'Reversed: Advance payment',null,r.id);
  perform pv.settle(r.client);
end $$;

-- Each movement has one event token and two balanced ledger entries.
create function pv.member_action(s pv.staff,op text,d jsonb,token uuid) returns void language plpgsql
set search_path=pg_catalog,pv as $$
declare src pv.clients; dst pv.clients; loan pv.loans; product pv.items; g pv.groups;
  amount numeric; source_account text; target_account text; source_loan uuid; target_loan uuid;
  note text; sender uuid:=nullif(d->>'client','')::uuid; receiver uuid:=coalesce(nullif(d->>'target','')::uuid,sender);
begin
  if s.role<>'admin' then raise exception 'Super admin access required.'; end if;
  if op='delete_group' then
    select gr.* into g from pv.groups gr join pv.branches b on b.id=gr.branch
      where gr.id=(d->>'id')::uuid and b.business=s.business for update of gr;
    if not found then raise exception 'Group unavailable.'; end if;
    if exists(select from pv.clients where team=g.id) or exists(select from pv.office where team=g.id)
      or exists(select from pv.sheets where team=g.id) then
      raise exception 'This group has members or history. Use Edit to make it inactive.';
    end if;
    insert into pv.events values(gen_random_uuid(),s.id,'deleted_group_record',to_jsonb(g),now());
    delete from pv.groups where id=g.id;
    return;
  end if;
  perform 1 from pv.clients where business=s.business and id in (sender,receiver) order by id for update;
  select * into src from pv.clients where id=sender and business=s.business;
  if not found then raise exception 'Member unavailable.'; end if;
  if op='delete_member' then
    if exists(select from pv.entries where client=sender) or exists(select from pv.loans where client=sender)
      or exists(select from pv.requests where client=sender) then
      raise exception 'This member has financial history. Use Exit member to close the account.';
    end if;
    insert into pv.events values(gen_random_uuid(),s.id,'deleted_member_record',
      to_jsonb(src)||jsonb_build_object('guarantors',(select jsonb_agg(x) from pv.guarantors x where client=sender)),now());
    delete from pv.guarantors where client=sender;
    delete from pv.clients where id=sender;
    return;
  end if;
  if not src.active then raise exception 'This member is inactive.'; end if;
  perform pv.settle(sender);
  if op='exit_member' then
    if exists(select from pv.loans where client=sender and balance>0) or pv.funds(sender,'excess')<>0
      or exists(select from pv.requests where client=sender and status='pending') then
      raise exception 'Clear loans, excess credit and pending entries before closing this account.';
    end if;
    amount:=pv.funds(sender,'savings');
    if amount>0 then
      select i.* into product from pv.items i join pv.groups gr on gr.branch=i.branch
        where gr.id=src.team and i.id=(d->>'item')::uuid and i.business=s.business for update of i;
      if not found or product.stock<1 then raise exception 'Choose an available asset for the remaining savings.'; end if;
      if product.price<>amount then raise exception 'The asset value must equal the remaining savings of KSh %.',amount; end if;
      update pv.items set stock=stock-1 where id=product.id;
      perform pv.post(sender,null,'savings',-amount,'Exit asset · '||product.name||' · '||token);
    elsif amount<>0 then raise exception 'Check the savings balance before closing this account.'; end if;
    update pv.clients set active=false where id=sender;
    return;
  end if;
  select * into dst from pv.clients where id=receiver and business=s.business and team=src.team and active;
  if not found then raise exception 'Select an active member of the same group.'; end if;
  if sender<>receiver then perform pv.settle(receiver); end if;
  amount:=pv.money(d->>'amount');
  if amount<=0 then raise exception 'Enter a positive amount.'; end if;
  source_account:=d->>'source'; target_account:=d->>'destination';
  source_loan:=nullif(d->>'source_loan','')::uuid; target_loan:=nullif(d->>'target_loan','')::uuid;
  if source_account is null or source_account not in ('savings','excess','contribution') or target_account is null
    or target_account not in ('savings','loan') then raise exception 'Select the source and destination accounts.'; end if;
  if source_account='contribution' then
    if receiver=sender or target_account<>'loan' or nullif(btrim(d->>'ref'),'') is null then
      raise exception 'Choose another member’s loan and enter the cash receipt number.';
    end if;
  elsif source_account='savings' then
    source_loan:=null;
    if amount>pv.funds(sender,'savings') then raise exception 'Insufficient savings.'; end if;
  else
    if not exists(select from pv.loans where id=source_loan and client=sender) or amount>pv.credit(source_loan) then
      raise exception 'Insufficient excess credit on this loan.';
    end if;
  end if;
  if target_account='loan' then
    select * into loan from pv.loans where id=target_loan and client=receiver and balance>0 for update;
    if not found or amount>loan.balance-pv.credit(loan.id) then raise exception 'Check the loan and remaining amount.'; end if;
    if exists(select from pv.requests where client=receiver and kind='payment' and status='pending' and details->>'loan'=loan.id::text) then
      raise exception 'Review pending repayments before transferring to this loan.';
    end if;
  else target_loan:=null; end if;
  if sender=receiver and (source_account=target_account or source_loan=target_loan) then
    raise exception 'Choose a different destination account.';
  end if;
  if nullif(btrim(d->>'reason'),'') is null then raise exception 'Enter the reason for the transfer.'; end if;
  if source_account='contribution' then
    perform pv.submit(s,receiver,'payment',jsonb_build_object('loan',target_loan,'amount',amount,
      'source','contribution','date',pv.today(),'ref',btrim(d->>'ref'),'contributor',sender,
      'note','Group contribution from '||src.reference||' · '||btrim(d->>'reason')));
    return;
  end if;
  note:='Transfer · '||token||' · '||btrim(d->>'reason');
  perform pv.post(sender,source_loan,source_account,-amount,note||' to '||dst.reference);
  perform pv.post(receiver,target_loan,target_account,amount*case when target_account='loan' then -1 else 1 end,note||' from '||src.reference);
  if target_account='loan' then update pv.loans set balance=balance-amount where id=target_loan; end if;
end $$;
revoke all on function pv.credit(uuid),pv.loan_number(uuid),pv.receipt_guard(),pv.member_action(pv.staff,text,jsonb,uuid)
 from public,anon,authenticated;

-- Reuse the installed routines so branch permissions and duplicate checks stay in effect.
do $install$
declare fn record; src text; old text; new text; change record;
begin
  for fn in select * from pv_backup_014.functions loop
    src:=fn.definition;
    for change in select * from (values
      ('pv.issue', 'if (select count(*) from pv.loans', $new$if q->>'term_based' is distinct from 'true' then
    raise exception 'Open and save this earlier application again to review the new terms.';
  end if;
  if (select count(*) from pv.loans$new$),
      ('pv.issue', $old$perform pv.post(c,l,'savings',-(q->>'fee')::numeric,'Processing fee',issued_on);
  perform pv.post(c,l,'charges',(q->>'fee')::numeric,'Processing fee',issued_on);
  perform pv.post(c,l,'savings',-(q->>'deposit')::numeric,'Item deposit',issued_on);$old$,''),
      ('pv.issue', 'insert into pv.loans(business,client,item,price', $new$if not exists(select from pv.clients where id=c and active) then raise exception 'This member is inactive.'; end if;
  insert into pv.loans(business,client,item,price$new$),
      ('pv.issue', 'returning id into l;', $new$returning id into l;
  if d ? 'application' then
    insert into pv.loan_terms(loan,request) values(l,(d->>'application')::uuid);
  end if;$new$),
      ('pv.approve', 'perform pv.issue(c,d);', $new$perform pv.issue(c,d||jsonb_build_object('application',r.id));$new$),
      ('pv.approve', 'paid:=least(v,pv.due(l));', $new$if v>l.balance-pv.credit(l.id) then raise exception 'Payment exceeds the remaining loan after excess credit.'; end if;
    paid:=case when d->>'source'='contribution' and d ? 'contributor' then v else least(v,pv.due(l)) end;$new$),
      ('pv.check_request', 'if new.kind=''loan'' then', $new$if not c.active then raise exception 'This member is inactive.'; end if;
  if new.kind='loan' then$new$),
      ('pv.check_request', $old$new.details:=new.details||pv.quote(pv.money(new.details->>'price'),pv.money(new.details->>'weekly'),c.business);$old$,
        $new$if new.details ? 'weeks' then
      new.details:=new.details||pv.term_quote(pv.money(new.details->>'price'),(new.details->>'weeks')::integer,c.business);
    else
      new.details:=new.details||pv.quote(pv.money(new.details->>'price'),pv.money(new.details->>'weekly'),c.business);
    end if;$new$),
      ('pv.check_request', 'room:=greatest(0,least(room,l.balance));', $new$room:=greatest(0,l.balance-pv.credit(l.id)
      -coalesce((select sum((details->>'amount')::numeric) from pv.requests
        where client=c.id and kind='payment' and status='pending' and details->>'loan'=l.id::text),0));$new$),
      ('pv.submit', 'if s.role=''admin'' then perform pv.settle(c); end if;', $new$if s.role='admin' or k='payment' then perform pv.settle(c); end if;$new$),
      ('pv.submit', 'if s.role=''admin'' and k<>''loan'' then', $new$if (s.role='admin' and k<>'loan') or (s.role='officer' and k='payment') then
    if s.role='officer' and k='payment' and r.details->>'possible_duplicate'='true' then
      raise exception 'Possible duplicate repayment. Check the member’s payment history first.';
    end if;$new$),
      ('pv.can', 'flag=''submit_orders'' and s.role=''assistant''', 'flag=''submit_orders'' and s.role in (''assistant'',''officer'')'),
      ('public.pv_save', 'if operation=''group'' then', $new$if operation in ('transfer','exit_member','delete_group','delete_member') then
    perform pv.member_action(s,operation,data,token);
    return;
  end if;
  if operation='group' then$new$),
      ('public.pv_save', 'if edit is null then insert into pv.groups', $new$if g.number is not null then
      perform pg_advisory_xact_lock(hashtextextended(s.business::text||':'||g.number,0));
      if exists(select from pv.groups gr join pv.branches b on b.id=gr.branch
          where b.business=s.business and gr.number=g.number and gr.id<>g.id) then
        raise exception 'This group number is already in use. Choose a different number.';
      end if;
    end if;
    if edit is null then insert into pv.groups$new$),
      ('public.pv_save', 'when ''clients_business_reference_key'' then', 'when ''pv_member_number_key'' then ''Another member already uses this number.''
      when ''clients_business_reference_key'' then'),
      ('public.pv_save', 'if s.role<>''admin'' and (r.kind<>''loan'' or not pv.can(s,''approve_orders'')) then', 'if s.role<>''admin'' then'),
      ('public.pv_save', 'if not m.active and exists(select from pv.loans', $new$if not m.active and exists(select from pv.clients where id=m.id and active)
        and (pv.funds(m.id,'savings')<>0 or pv.funds(m.id,'excess')<>0 or exists(select from pv.requests where client=m.id and status='pending')) then
        raise exception 'Use Exit member to settle savings and pending transactions first.';
    end if;
    if not m.active and exists(select from pv.loans$new$),
      ('public.pv_save', 'if not g.active and exists(select from pv.loans', $new$if not g.active and exists(select from pv.clients where team=g.id and active) then
      raise exception 'Move or close the active member accounts before deactivating the group.';
    end if;
    if not g.active and exists(select from pv.loans$new$),
      ('public.pv_save', 'if tm is null then raise exception ''Choose a group.''; end if;
    perform 1 from pv.groups where id=tm for update;', $new$if tm is null or not g.active or not pv.sees(s,g.branch,g.officer) then raise exception 'Choose an assigned active group.'; end if;
    perform 1 from pv.groups where id=tm for update;$new$),
      ('public.pv_save', $old$'loan',x->>'loan','meeting',day$old$, $new$'loan',x->>'loan','meeting',day,'ref',nullif(btrim(x->>'ref'),''),
          'treasurer',nullif(btrim(x->>'treasurer'),''),'officer',s.name,'officer_signed',x->>'officer_signed','sheet',token$new$),
      ('public.pv_save', $old$'weekly',pv.money(d->>'weekly'),'date',pv.day(d->>'date'),'note',nullif(btrim(d->>'note'),''));$old$, $new$'weekly',pv.money(d->>'weekly'),'weeks',nullif(d->>'weeks','')::integer,'date',pv.day(d->>'date'),'note',nullif(btrim(d->>'note'),''),'purpose',nullif(btrim(d->>'purpose'),''),
      'landmark',nullif(btrim(d->>'landmark'),''),'signature',nullif(btrim(d->>'signature'),''));$new$),
      ('public.pv_action', $old$'charges',50,'Registration fee'$old$, $new$'charges',(select registration_fee from pv.preferences where business=s.business),'Registration fee'$new$),
      ('public.pv_action', 'Confirm receipt of KSh 50 registration fee.', 'Confirm receipt of the registration fee.'),
      ('public.pv_list', $old$select r.id,r.client,r.details,r.status,r.created_at,pv.request_day$old$,
        $new$select r.id,r.client,r.details,r.status,r.created_at,c.phone,coalesce(l.opening-l.balance,0) as paid,
          coalesce(l.balance,(r.details->>'opening')::numeric) as balance,pv.loan_number(l.id) as loan_number,pv.request_day$new$),
      ('public.pv_list', $old$from pv.requests r join pv.clients c on c.id=r.client join pv.groups g on g.id=c.team join pv.staff t on t.id=r.submitted_by
      where r.kind='loan'$old$, $new$from pv.requests r join pv.clients c on c.id=r.client join pv.groups g on g.id=c.team join pv.staff t on t.id=r.submitted_by
      left join pv.loan_terms lt on lt.request=r.id left join pv.loans l on l.id=lt.loan
      where r.kind='loan'$new$),
      ('public.pv_desk', $old$'loan_dates',true$old$, $new$'loan_dates',true,'meeting_accounts',true$new$),
      ('public.pv_desk', $old$select c.id,c.name,c.reference,pv.funds(c.id,'savings') as savings,$old$, $new$select c.id,c.name,c.reference,c.phone,pv.funds(c.id,'savings') as savings,
        coalesce((select sum((r.details->>'amount')::numeric) from pv.requests r where r.client=c.id and r.kind='saving' and r.status='pending'),0) as waiting_savings,$new$),
      ('public.pv_desk', $old$'balance',l.balance,'due',pv.due(l)$old$, $new$'balance',l.balance,'due',pv.due(l),
          'credit',pv.credit(l.id),'number',coalesce(l.legacy_ref,pv.loan_number(l.id)),'issued',l.issued,'opening',l.opening$new$),
      ('public.pv_desk', $old$'guarantors',coalesce$old$, $new$'credits',coalesce((select jsonb_object_agg(l.id,pv.credit(l.id)) from pv.loans l where l.client=team_id),'{}'),
      'applications',coalesce((select jsonb_object_agg(t.loan,r.details) from pv.loan_terms t join pv.requests r on r.id=t.request where r.client=team_id),'{}'),
      'guarantors',coalesce$new$),
      ('public.pv_list', $old$l.opening-l.balance as paid,l.legacy_ref$old$, $new$l.opening-l.balance as paid,pv.credit(l.id) as credit,coalesce(l.legacy_ref,pv.loan_number(l.id)) as loan_number,
        (select r.details from pv.loan_terms t join pv.requests r on r.id=t.request where t.loan=l.id) as terms,l.legacy_ref$new$),
      ('public.pv_list', $old$'issued_interest',coalesce(sum(interest),0)$old$,
        $new$'issued_interest',coalesce(sum(interest),0),'financed_fees',coalesce(sum(opening-price-interest)
          filter(where exists(select from pv.loan_terms t where t.loan=book.id)),0)$new$),
      ('public.pv_list', $old$when e.account='savings' and e.note not in$old$, $new$when e.account='savings' and e.note not like 'Transfer · %' and e.note not like 'Exit asset · %' and e.note not in$new$),
      ('public.pv_dashboard', $old$when e.account='savings' and e.note not in$old$, $new$when e.account='savings' and e.note not like 'Transfer · %' and e.note not like 'Exit asset · %' and e.note not in$new$)
    ) as changes(routine,needle,replacement) where fn.signature like routine||'(%'
    loop
      if strpos(src,change.needle)=0 then raise exception 'Unexpected routine % at %',fn.signature,change.needle; end if;
      src:=replace(src,change.needle,change.replacement);
    end loop;
    if fn.signature like 'public.pv_work%' then
      -- Use the same locked, idempotent meeting path for older clients.
      src:=replace(src,'  insert into pv.events values(token,s.id,operation,data,now())', $new$  if operation='sheet' then
    perform public.pv_save('sheet',data,token);
    return;
  end if;
  insert into pv.events values(token,s.id,operation,data,now())$new$);
    end if;
    if src<>fn.definition then execute src; end if;
  end loop;
end $install$;
do $verify$
declare t text; changed boolean;
begin
  foreach t in array array['businesses','staff','branches','groups','clients','loans','entries','requests','events',
    'items','office','preferences','sheets','sheet_lines','guarantors'] loop
    execute format('select exists(select from pv.%1$I except all select from pv_backup_014.%1$I)
      or exists(select from pv_backup_014.%1$I except all select from pv.%1$I)',t) into changed;
    if changed then raise exception 'Existing % records changed. Installation stopped.',t; end if;
  end loop;
  if exists(select from pv.preferences p where p.interest_rate=5 and p.fee_rate=5 and p.max_weeks>=12
      and (pv.term_quote(3000,12,p.business)->>'opening')::numeric<>3600)
    or strpos(pg_get_functiondef('public.pv_save(text,jsonb,uuid)'::regprocedure),'pv.member_action')=0
    or strpos(pg_get_functiondef('public.pv_desk(text,uuid,integer,text)'::regprocedure),'meeting_accounts')=0
    or strpos(pg_get_functiondef('pv.issue(uuid,jsonb)'::regprocedure),'Item deposit')>0
    or strpos(pg_get_functiondef('pv.submit(pv.staff,uuid,text,jsonb)'::regprocedure),'s.role=''officer''')=0 then
    raise exception 'Installation check failed.';
  end if;
end $verify$;
commit;
select a.*,'Verified' as records_unchanged,true as meeting_accounts_enabled from pv_backup_014.audit a;
