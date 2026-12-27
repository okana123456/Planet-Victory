begin;
-- Planet Victory 012. Install after 011. The existing names and balances stay as recorded.
lock table pv.groups,pv.clients,pv.items,pv.loans,pv.entries,pv.requests in share row exclusive mode;
create schema pv_backup_012;
revoke all on schema pv_backup_012 from public,anon,authenticated;
create table pv_backup_012.audit as
select (select count(*) from pv.groups) groups,(select count(*) from pv.clients) members,
  (select count(*) from pv.items) products,(select count(*) from pv.loans) loans,
  (select count(*) from pv.entries) entries,(select coalesce(sum(balance),0) from pv.loans) outstanding,
  (select coalesce(sum(stock),0) from pv.items) stock_units;
create table pv_backup_012.functions as
select signature,pg_get_functiondef(signature::regprocedure) definition
from unnest(array['public.pv_list(text,jsonb)','public.pv_do(text,jsonb,uuid)']) signature;
do $backup$
declare t text;
begin
  if strpos(pg_get_functiondef('public.pv_desk(text,uuid,integer,text)'::regprocedure),'loan_dates')=0 then
    raise exception 'Install Planet Victory 011 first.';
  end if;
  foreach t in array array['groups','clients','items','loans','entries','requests','audit','functions'] loop
    if t not in ('audit','functions') then
      execute format('create table pv_backup_012.%I as table pv.%I',t,t);
    end if;
    execute format('alter table pv_backup_012.%I enable row level security',t);
    execute format('revoke all on pv_backup_012.%I from public,anon,authenticated',t);
  end loop;
end $backup$;

-- Preserve the person's spelling. Collapse pasted tabs, line breaks and non-breaking spaces.
create function pv.name_text(value text) returns text language sql immutable strict
set search_path=pg_catalog as $$
  select btrim(regexp_replace(replace(value,chr(160),' '),'[[:space:]]+',' ','g'))
$$;
create function pv.name_key(value text) returns text language sql immutable strict
set search_path=pg_catalog,pv as $$
  select lower(replace(pv.name_text(value),' ',''))
$$;

create function pv.clean_names() returns trigger language plpgsql set search_path=pg_catalog,pv as $$
declare key_text text; duplicate boolean;
begin
  if tg_table_name='loans' then
    new.item:=pv.name_text(new.item);
    if new.item='' then raise exception 'Enter the product name.'; end if;
    return new;
  elsif tg_table_name='requests' then
    if new.kind='loan' and new.details ? 'item' then
      new.details:=jsonb_set(new.details,'{item}',to_jsonb(pv.name_text(new.details->>'item')));
      if new.details->>'item'='' then raise exception 'Enter the product name.'; end if;
    end if;
    return new;
  end if;
  if tg_op='UPDATE' and new.name is not distinct from old.name then return new; end if;
  new.name:=pv.name_text(new.name);
  if coalesce(new.name,'')='' then raise exception 'Enter a name.'; end if;
  -- Members can share names. Their ID and reference remain the identifiers.
  if tg_table_name='clients' then return new; end if;
  key_text:=pv.name_key(new.name);
  if tg_op='UPDATE' and key_text=pv.name_key(old.name) and new.branch=old.branch then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(tg_table_name||new.branch::text||key_text,0));
  if tg_table_name='items' then
    select exists(select from pv.items where branch=new.branch and id<>new.id and pv.name_key(name)=key_text) into duplicate;
    if duplicate then raise exception 'This product is already in this branch. Use the existing inventory item.'; end if;
  else
    select exists(select from pv.groups where branch=new.branch and id<>new.id and pv.name_key(name)=key_text) into duplicate;
    if duplicate then raise exception 'A group with this name already exists in this branch. Choose the existing group.'; end if;
  end if;
  return new;
end $$;
revoke all on function pv.clean_names(),pv.name_text(text),pv.name_key(text) from public,anon,authenticated;
create trigger pv_clean_group before insert or update of name on pv.groups for each row execute function pv.clean_names();
create trigger pv_clean_client before insert or update of name on pv.clients for each row execute function pv.clean_names();
create trigger pv_clean_item before insert or update of name on pv.items for each row execute function pv.clean_names();
create trigger pv_clean_loan before insert on pv.loans for each row execute function pv.clean_names();
create trigger pv_clean_loan_request before insert or update of details on pv.requests for each row execute function pv.clean_names();

-- Non-unique indexes allow existing spelling variants to remain separate.
create index pv_items_name_lookup on pv.items(branch,pv.name_key(name));
create index pv_groups_name_lookup on pv.groups(branch,pv.name_key(name));
do $install$
declare src text;
begin
  select definition into src from pv_backup_012.functions where signature='public.pv_do(text,jsonb,uuid)';
  if strpos(src,'lower(name)=lower(btrim(x->>''name''))')=0 then raise exception 'Unexpected inventory import function.'; end if;
  execute replace(src,'lower(name)=lower(btrim(x->>''name''))','pv.name_key(name)=pv.name_key(x->>''name'')');
  select definition into src from pv_backup_012.functions where signature='public.pv_list(text,jsonb)';
  if strpos(src,'coalesce(btrim(f->>''search''),'''')')=0 then raise exception 'Unexpected search function.'; end if;
  src:=replace(src,'coalesce(btrim(f->>''search''),'''')','coalesce(pv.name_key(f->>''search''),'''')');
  src:=regexp_replace(src,'(concat_ws\([^\n]+?\)) ilike q','(q=''%%'' or pv.name_key(\1) like q)','g');
  if strpos(src,'pv.name_key(concat_ws(')=0 or strpos(src,' ilike q')>0 then raise exception 'Search update failed.'; end if;
  -- Use the group ID for member selection when two branches use the same group name.
  src:=replace(src,'c.active,g.name as team,pv.funds','c.active,g.id as group_id,g.name as team,pv.funds');
  execute src;
end $install$;
do $verify$
declare t text; changed boolean;
begin
  foreach t in array array['groups','clients','items','loans','entries','requests'] loop
    execute format('select exists(select from pv.%1$I except select from pv_backup_012.%1$I)
      or exists(select from pv_backup_012.%1$I except select from pv.%1$I)',t) into changed;
    if changed then raise exception 'Existing % records changed. Installation stopped.',t; end if;
  end loop;
end $verify$;
commit;
select a.*, 'Verified' as records_unchanged, pv.name_key(E'  SOFA\t  Set  ')=pv.name_key('Sofa set') as matching_enabled
from pv_backup_012.audit a;
