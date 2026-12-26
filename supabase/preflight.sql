-- Planet Victory kzugossbfbvbhfurrthx, 2026-12-26. Baseline returned 0,0,0,true.
-- Empty application backup: no tables, records, logins or application RPCs to restore.
select (select count(*) from auth.users) as staff_logins,
  (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname in ('public','pv') and relkind in ('r','v','p','m')) as tables_views,
  (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname in ('public','pv') and proname like 'pv_%') as existing_rpc,
  to_regnamespace('pv') is null as new_schema;
