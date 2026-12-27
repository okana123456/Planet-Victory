begin;
-- Planet Victory 013. Keep all historical records intact. Run after 012.
lock table pv.groups,pv.clients,pv.requests,pv.loans,pv.entries,pv.events,pv.items,pv.office in share row exclusive mode;
create schema pv_backup_013;
revoke all on schema pv_backup_013 from public,anon,authenticated;
create table pv_backup_013.audit as
select (select count(*) from pv.groups) groups,(select count(*) from pv.clients) members,
 (select count(*) from pv.requests) requests,(select count(*) from pv.loans) loans,
 (select count(*) from pv.entries) entries,(select coalesce(sum(balance),0) from pv.loans) outstanding,
 (select coalesce(sum(amount),0) from pv.entries where account='savings') savings,
 (select coalesce(sum(amount),0) from pv.entries where account='charges') charges,
 (select coalesce(sum(amount),0) from pv.entries where account='excess') excess;
create table pv_backup_013.functions as
select signature,pg_get_functiondef(signature::regprocedure) definition
from unnest(array['public.pv_save(text,jsonb,uuid)','public.pv_action(text,jsonb,uuid)','pv.import_loans(jsonb)']) signature;
do $backup$
declare t text;
begin
  if to_regprocedure('pv.name_key(text)') is null then raise exception 'Install Planet Victory 012 first.'; end if;
  foreach t in array array['groups','clients','requests','loans','entries','events','items','office','audit','functions'] loop
    if t not in ('audit','functions') then
      execute format('create table pv_backup_013.%I as table pv.%I',t,t);
    end if;
    execute format('alter table pv_backup_013.%I enable row level security',t);
    execute format('revoke all on pv_backup_013.%I from public,anon,authenticated',t);
  end loop;
end $backup$;

-- Keep leading zeroes. Use the original spelling for display.
create function pv.id_key(value text) returns text language sql immutable strict
set search_path=pg_catalog,pv as $$
  select nullif(replace(pv.name_key(value),'-',''),'')
$$;
create function pv.phone_key(value text) returns text language sql immutable strict
set search_path=pg_catalog as $$
  select case when length(digits)>=9 then right(digits,9) end
  from (select regexp_replace(value,'[^0-9]','','g') digits) x
$$;
do $audit$
begin
  if exists(select from pv.clients where pv.id_key(national_id) is not null
    group by business,pv.id_key(national_id) having count(*)>1) then
    raise exception 'Existing national ID matches need review. No records changed.';
  end if;
  if exists(select from pv.groups group by branch,pv.name_key(name) having count(*)>1) then
    raise exception 'Existing group matches need review. No records changed.';
  end if;
  if exists(select from pv.loans where legacy_ref is not null
    group by business,pv.name_key(legacy_ref) having count(*)>1) then
    raise exception 'Existing old loan references need review. No records changed.';
  end if;
end $audit$;
-- Unique indexes also cover simultaneous submissions from different devices.
create unique index pv_client_id_key on pv.clients(business,pv.id_key(national_id));
create unique index pv_group_name_key on pv.groups(branch,pv.name_key(name));
create unique index pv_old_loan_key on pv.loans(business,pv.name_key(legacy_ref)) where legacy_ref is not null;
create index pv_member_phone on pv.clients(business,pv.phone_key(phone));
create index pv_member_name on pv.clients(team,pv.name_key(name));
create index pv_loan_match on pv.loans(client,pv.name_key(item)) where balance>0;

create function pv.valid_id() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
begin
  if new.national_id is not null and pv.id_key(new.national_id) is null then
    raise exception 'Enter a valid national ID number.';
  end if;
  return new;
end $$;
create trigger pv_valid_id before insert or update of national_id on pv.clients for each row execute function pv.valid_id();

-- Only disclose member details within the caller's assigned groups.
create function pv.member_matches(s pv.staff, d jsonb) returns jsonb language sql stable
set search_path=pg_catalog,pv as $$
  select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from (
    select c.id,c.name,c.reference,g.name as team,c.active,
      coalesce(pv.id_key(c.national_id)=pv.id_key(d->>'national_id'),false) as same_id,
      coalesce(pv.phone_key(c.phone)=pv.phone_key(d->>'phone'),false) as same_phone,
      pv.name_key(c.name)=pv.name_key(d->>'name') as same_name
    from pv.clients c join pv.groups g on g.id=c.team
    where c.business=s.business and pv.sees(s,g.branch,g.officer)
      and c.id::text is distinct from d->>'id'
      and (pv.id_key(c.national_id)=pv.id_key(d->>'national_id')
        or pv.phone_key(c.phone)=pv.phone_key(d->>'phone')
        or (c.team::text=d->>'team' and pv.name_key(c.name)=pv.name_key(d->>'name')))
    order by same_id desc,same_phone desc,c.created_at limit 10
  ) x
$$;

-- Without an ID, the same name and phone in a group need a deliberate decision.
create function pv.check_member(s pv.staff,m pv.clients,d jsonb) returns void language plpgsql
set search_path=pg_catalog,pv as $$
declare matches jsonb;
begin
  if m.national_id is null then
    perform 1 from pv.groups where id=m.team for update;
    matches:=pv.member_matches(s,to_jsonb(m));
    if exists(select from jsonb_array_elements(matches) x where (x->>'same_phone')::boolean and (x->>'same_name')::boolean) then
      perform pv.require_review(s,matches,d);
    end if;
  end if;
end $$;

-- Compare original amounts so repayments cannot hide an earlier loan.
create function pv.matches(c uuid,k text,d jsonb,skip_id uuid default null) returns jsonb
language sql stable set search_path=pg_catalog,pv as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.day,x.id),'[]'::jsonb) from (
    select r.id,r.status,pv.request_day(r.details,r.created_at) as day,
      r.details->>'item' as item,coalesce(r.details->>'price',r.details->>'amount')::numeric as amount,
      r.details->>'ref' as reference,t.name as submitted
    from pv.requests r join pv.staff t on t.id=r.submitted_by
    where r.client=c and r.id is distinct from skip_id and r.kind=k and
      ((k='loan' and r.status='pending' and pv.name_key(r.details->>'item')=pv.name_key(d->>'item')
        and ((d ? 'price' and (r.details->>'price')::numeric=(d->>'price')::numeric)
          or (d ? 'balance' and (r.details->>'opening')::numeric=(d->>'balance')::numeric)))
      or (k in ('saving','payment') and r.status in ('approved','pending')
        and (r.details->>'amount')::numeric=(d->>'amount')::numeric
        and r.details->>'loan' is not distinct from d->>'loan'
        and pv.request_day(r.details,r.created_at)=pv.request_day(d,now())
        and coalesce(r.details->>'source','')<>'mpesa' and coalesce(d->>'source','')<>'mpesa'))
    union all
    select l.id,'active',l.issued,l.item,coalesce(l.price,l.opening),l.legacy_ref,null
    from pv.loans l where k='loan' and l.client=c and l.balance>0
      and pv.name_key(l.item)=pv.name_key(d->>'item')
      and ((d ? 'price' and l.price=(d->>'price')::numeric)
        or l.opening=coalesce(d->>'balance',d->>'opening')::numeric)
  ) x
$$;
create function pv.match_ids(matches jsonb) returns jsonb language sql immutable set search_path=pg_catalog as $$
  select coalesce(jsonb_agg(m->'id' order by m->>'id'),'[]'::jsonb) from jsonb_array_elements(matches) m
$$;
create function pv.require_review(s pv.staff,matches jsonb,d jsonb) returns void language plpgsql
set search_path=pg_catalog,pv as $$
begin
  if matches='[]'::jsonb then return; end if;
  if s.role<>'admin' or nullif(btrim(d->>'duplicate_reason'),'') is null
      or d->'reviewed' is distinct from pv.match_ids(matches) then
    raise exception 'Possible duplicate. The super admin must review the matching records before proceeding.';
  end if;
end $$;
create function pv.flag_request() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
declare matches jsonb;
begin
  if new.kind not in ('loan','saving','payment') then return new; end if;
  perform 1 from pv.clients where id=new.client for update;
  new.details:=new.details-'possible_duplicate';
  matches:=pv.matches(new.client,new.kind,new.details,new.id);
  if matches<>'[]'::jsonb then
    new.details:=new.details||jsonb_build_object('possible_duplicate',true);
  end if;
  return new;
end $$;
create trigger pv_flag_request before insert or update of details on pv.requests
for each row execute function pv.flag_request();

-- Recheck under the existing member lock before posting money or moving stock.
create function pv.check_approval(s pv.staff,r pv.requests,d jsonb) returns void language plpgsql
set search_path=pg_catalog,pv as $$
begin
  if r.kind in ('loan','payment','saving') then
    perform pv.require_review(s,pv.matches(r.client,r.kind,r.details,r.id),d);
  end if;
end $$;
create function pv.check_import(c uuid,d jsonb) returns void language plpgsql set search_path=pg_catalog,pv as $$
declare s pv.staff;
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if exists(select from pv.loans where business=s.business and pv.name_key(legacy_ref)=pv.name_key(d->>'ref')) then
    raise exception 'This old loan reference already exists. Check the member’s loans.';
  end if;
  perform pv.require_review(s,pv.matches(c,'loan',d),d);
end $$;

-- An event is committed in the same transaction as its submission.
create function public.pv_receipt(token uuid) returns boolean language plpgsql security definer
set search_path=pg_catalog,pv as $$
begin
  if not exists(select from pv.staff where id=auth.uid() and active) then raise exception 'Active staff access required.'; end if;
  return exists(select from pv.events where id=token and actor=auth.uid());
end $$;
-- A manual payment can legitimately repeat. Require a review only for a matching amount and date.
create function pv.entry_matches(c uuid,d jsonb) returns jsonb language plpgsql stable set search_path=pg_catalog,pv as $$
declare result jsonb:='[]';
begin
  if nullif(d->>'payment','')::numeric>0 then
    result:=pv.matches(c,'payment',d||jsonb_build_object('amount',d->>'payment'));
  end if;
  if nullif(d->>'saving','')::numeric>0 then
    result:=result||pv.matches(c,'saving',(d-'loan')||jsonb_build_object('amount',d->>'saving'));
  end if;
  return result;
end $$;
create function public.pv_review(request_id uuid default null, imports jsonb default null, member jsonb default null, entry jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pv as $$
declare s pv.staff; r pv.requests; x jsonb; c uuid; result jsonb:='[]';
begin
  select * into s from pv.staff where id=auth.uid() and active;
  if not found then raise exception 'Active staff access required.'; end if;
  if member is not null and s.role in ('admin','officer') then
    return pv.member_matches(s,member);
  elsif entry is not null and s.role='admin' then
    select id into c from pv.clients where id=(entry->>'client')::uuid and business=s.business;
    if not found then raise exception 'Member unavailable.'; end if;
    return pv.entry_matches(c,entry);
  elsif request_id is not null then
    select rq.* into r from pv.requests rq join pv.clients cl on cl.id=rq.client join pv.groups g on g.id=cl.team
    where rq.id=request_id and rq.status='pending' and cl.business=s.business and pv.sees(s,g.branch,g.officer)
      and (s.role='admin' or (rq.kind='loan' and pv.can(s,'approve_orders')));
    if not found then raise exception 'Request already decided or unavailable.'; end if;
    return pv.matches(r.client,r.kind,r.details,r.id);
  elsif imports is not null and s.role='admin' then
    if jsonb_typeof(imports)<>'array' or jsonb_array_length(imports) not between 1 and 500 then
      raise exception 'Import 1–500 loans per batch.';
    end if;
    if exists(select from jsonb_array_elements(imports) a join pv.loans l
      on l.business=s.business and pv.name_key(l.legacy_ref)=pv.name_key(a->>'ref')) then
      raise exception 'This old loan reference already exists. Check the member’s loans.';
    end if;
    if exists(select from jsonb_array_elements(imports) a
      group by a->>'client',pv.name_key(a->>'item'),(a->>'balance')::numeric having count(*)>1) then
      raise exception 'Matching loans in this batch. Check the rows and enter separate loans individually.';
    end if;
    for x in select * from jsonb_array_elements(imports) loop
      select id into c from pv.clients where business=s.business and reference=btrim(x->>'client');
      if not found then raise exception 'Unknown client reference %',x->>'client'; end if;
      result:=result||jsonb_build_array(pv.matches(c,'loan',x));
    end loop;
    return result;
  end if;
  raise exception 'Review unavailable for this role.';
end $$;
revoke all on function pv.id_key(text),pv.phone_key(text),pv.valid_id(),pv.member_matches(pv.staff,jsonb),
 pv.check_member(pv.staff,pv.clients,jsonb),pv.matches(uuid,text,jsonb,uuid),pv.match_ids(jsonb),pv.require_review(pv.staff,jsonb,jsonb),pv.flag_request(),
 pv.check_approval(pv.staff,pv.requests,jsonb),pv.check_import(uuid,jsonb),pv.entry_matches(uuid,jsonb),
 public.pv_receipt(uuid),public.pv_review(uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.pv_receipt(uuid),public.pv_review(uuid,jsonb,jsonb,jsonb) to authenticated;

-- Keep the existing approval, date, role and financial rules.
do $install$
declare src text; fn record; hook text;
begin
  for fn in select * from pv_backup_013.functions loop
    src:=fn.definition;
    if fn.signature='pv.import_loans(jsonb)' then
      hook:='insert into pv.loans(';
      if strpos(src,hook)=0 then raise exception 'Unexpected import routine.'; end if;
      src:=replace(src,hook,'perform pv.check_import(c,row_data); '||hook);
      hook:='for row_data in select';
      if strpos(src,hook)=0 then raise exception 'Unexpected import batch routine.'; end if;
      src:=replace(src,hook,'if exists(select from jsonb_array_elements(rows) a
        group by a->>''client'',pv.name_key(a->>''item''),(a->>''balance'')::numeric having count(*)>1) then
        raise exception ''Matching loans in this batch. Check the rows and enter separate loans individually.'';
      end if; '||hook);
    else
      hook:='perform pv.approve(r);';
      if strpos(src,hook)=0 then raise exception 'Unexpected approval routine.'; end if;
      src:=replace(src,hook,'perform pv.check_approval(s,r,'||
        case when fn.signature like 'public.pv_save%' then 'data' else 'payload' end||'); '||hook);
      if fn.signature like 'public.pv_save%' then
        hook:='insert into pv.clients select (m).*;';
        if strpos(src,hook)=0 then raise exception 'Unexpected member routine.'; end if;
        src:=replace(src,hook,'perform pv.check_member(s,m,data); '||hook);
        hook:='elsif operation=''entry'' then';
        if strpos(src,hook)=0 then raise exception 'Unexpected payment routine.'; end if;
        src:=replace(src,hook,hook||'
    if s.role=''admin'' then
      perform 1 from pv.clients where id=cl and business=s.business for update;
      perform pv.require_review(s,pv.entry_matches(cl,data),data);
    end if;');
        src:=replace(src,'when ''clients_national_id'' then','when ''pv_client_id_key'' then ''A member with this national ID already exists.''
          when ''pv_group_name_key'' then ''This group already exists in this branch.''
          when ''clients_national_id'' then');
      end if;
    end if;
    execute src;
  end loop;
end $install$;
do $verify$
declare t text; changed boolean;
begin
  foreach t in array array['groups','clients','requests','loans','entries','events','items','office'] loop
    execute format('select exists(select from pv.%1$I except all select from pv_backup_013.%1$I)
      or exists(select from pv_backup_013.%1$I except all select from pv.%1$I)',t) into changed;
    if changed then raise exception 'Existing % records changed. Installation stopped.',t; end if;
  end loop;
end $verify$;
commit;
select a.*,'Verified' as records_unchanged,
  pv.id_key('00-12 34')='001234' and to_regclass('pv.pv_client_id_key') is not null
  and to_regclass('pv.pv_group_name_key') is not null and to_regclass('pv.pv_old_loan_key') is not null
  and has_function_privilege('authenticated','public.pv_review(uuid,jsonb,jsonb,jsonb)','execute')
  and has_function_privilege('authenticated','public.pv_receipt(uuid)','execute')
  and not has_function_privilege('anon','public.pv_receipt(uuid)','execute') as duplicate_protection_enabled
from pv_backup_013.audit a;
