-- Only for a fresh installation, before provisioning or recording any transactions.
begin;
lock table pv.staff,pv.branches,pv.groups,pv.clients,pv.loans,pv.entries,pv.events,pv.requests in access exclusive mode;
do $$
begin
  if exists(select from pv.staff union all select from pv.branches union all select from pv.groups
    union all select from pv.clients union all select from pv.entries union all select from pv.events
    union all select from pv.requests union all select from pv.loans) then
    raise exception 'Business records exist. Stop and prepare a separate recovery plan.';
  end if;
  if to_regclass('cron.job') is not null then
    perform cron.unschedule(jobid) from cron.job where jobname='planet-victory-due';
  end if;
end $$;
drop function public.pv_action(text,jsonb,uuid), public.pv_view(uuid,text,integer);
drop schema pv cascade;
commit;
