begin;
-- Run after the original 005. Safe to run more than once. Changes no business records.
-- Expenses and purchases become visible to the super admin only.
do $fix$
declare
  src text := pg_get_functiondef('public.pv_desk(text,uuid,integer,text)'::regprocedure);
  wrong text := '''suppliers'',''purchases'',''expenses'')';
  fixed text := '''suppliers'',''purchase'',''expense'')';
begin
  if strpos(src,fixed)>0 then return; end if;
  if strpos(src,wrong)=0 then raise exception 'pv_desk is not the version from 005. Nothing was changed.'; end if;
  execute replace(src,wrong,fixed);
end $fix$;
commit;

-- Real comparison against the backup taken when 005 ran (read only).
select
  (select count(*) from pv_backup_005.entries b left join pv.entries n on n.id=b.id
    where n.id is null or not to_jsonb(n) @> to_jsonb(b)) as old_entries_changed_or_missing,
  (select count(*) from pv.entries n where not exists(select from pv_backup_005.entries b where b.id=n.id)) as new_entries_since_005,
  (select count(*) from pv_backup_005.loans b left join pv.loans n on n.id=b.id where n.id is null) as loans_missing,
  (select count(*) from pv_backup_005.loans b join pv.loans n on n.id=b.id where n.balance is distinct from b.balance) as loan_balances_changed,
  strpos(pg_get_functiondef('public.pv_desk(text,uuid,integer,text)'::regprocedure),'''purchase'',''expense'') and s.role')>0 as access_fixed;
