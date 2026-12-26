begin;
-- Officers see and work on only the groups assigned to them. Run after 007. Safe to run again. Changes no records.
create or replace function pv.sees(s pv.staff, branch uuid, officer uuid) returns boolean language sql stable as $$
  select s.branch is null or (branch=s.branch and (s.role<>'officer' or coalesce(officer=s.id,false)))
$$;
do $fix$
declare f text; src text; gate text:=$t$  if (section='orders' and not (pv.can(s,'submit_orders') or pv.can(s,'approve_orders')))
    or (section='inventory' and not (pv.can(s,'submit_orders') or pv.can(s,'manage_inventory') or pv.can(s,'manage_suppliers'))) then
    raise exception 'You do not have permission to open this page.'; end if;
$t$;
begin
  foreach f in array array['public.pv_view(uuid,text,integer)','public.pv_action(text,jsonb,uuid)','public.pv_work(text,jsonb,uuid)',
    'public.pv_save(text,jsonb,uuid)','public.pv_desk(text,uuid,integer,text)','pv.submit(pv.staff,uuid,text,jsonb)'] loop
    src:=pg_get_functiondef(f::regprocedure);
    if strpos(src,'pv.sees(')>0 then continue; end if;
    src:=regexp_replace(src,'s\.branch is null or (groups|gr|g)\.branch=s\.branch','pv.sees(s,\1.branch,\1.officer)','g');
    src:=replace(src,'s.branch is null or s.branch=g.branch','pv.sees(s,g.branch,g.officer)');
    if f like '%pv_desk%' then
      src:=replace(src,'s.branch is null or b.id=s.branch','pv.sees(s,g.branch,g.officer)');
      src:=replace(src,'and o.kind=section','and o.kind=section and (s.role<>''officer'' or o.team is null or g.officer=s.id)');
      src:=replace(src,'  if section=''setup'' then',gate||'  if section=''setup'' then');
      if strpos(src,'o.team is null or g.officer')=0 or strpos(src,'permission to open this page')=0 then raise exception 'pv_desk is not the version from 007. Nothing was changed.'; end if;
    end if;
    if strpos(src,'pv.sees(')=0 then raise exception '% is not the expected version. Nothing was changed.',f; end if;
    execute src;
  end loop;
end $fix$;
commit;
select b.name as branch,g.name as group_name,coalesce(o.name,'NOT ASSIGNED: officers cannot see this group') as officer
from pv.groups g join pv.branches b on b.id=g.branch left join pv.staff o on o.id=g.officer where g.active order by g.officer is not null,1,2;
