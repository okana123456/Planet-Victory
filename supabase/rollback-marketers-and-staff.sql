begin;
-- Only roll back an unused installation. Keep saved activity, staff changes and payment records intact.
lock table pv.staff,pv.groups,pv.invitations,pv.events,pv.agents,pv.marketing_rates,pv.agent_activity,pv.retired_staff in share row exclusive mode;
do $rollback$
declare fn record;
begin
  if exists(select from pv.agents) or exists(select from pv.marketing_rates) or exists(select from pv.agent_activity)
    or exists(select from pv.retired_staff) or exists(select from pv.events except all select from pv_backup_015.events)
    or exists(select from pv.staff except all select from pv_backup_015.staff) then
    raise exception 'New records exist. Keep the current data and use a forward correction.';
  end if;
  for fn in select definition from pv_backup_015.functions loop execute fn.definition; end loop;
end $rollback$;
drop function pv.staff_change(pv.staff,text,jsonb),pv.credit_agent(pv.staff,uuid,text,uuid,jsonb),
 pv.marketing_save(pv.staff,text,jsonb,uuid),pv.marketing_report(pv.staff,jsonb);
drop table pv.agent_activity,pv.marketing_rates,pv.agents,pv.retired_staff;
commit;
select to_regclass('pv.agents') is null as restored;
