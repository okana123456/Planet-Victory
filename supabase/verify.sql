select (select count(*) from pv.entries) as entries,
  (select count(*) from pv.loans) as loans,
  (select count(*) from pv.staff) as staff,
  (select count(*) from pg_tables where schemaname='pv') as tables,
  (select count(*) from pg_tables where schemaname='pv' and rowsecurity) as rls,
  (select count(*) from cron.job where jobname='planet-victory-due' and active) as daily_job,
  has_function_privilege('authenticated','public.pv_action(text,jsonb,uuid)','execute') as staff_access,
  has_function_privilege('anon','public.pv_action(text,jsonb,uuid)','execute') as anonymous_access,
  has_schema_privilege('authenticated','pv','usage') as direct_access;
