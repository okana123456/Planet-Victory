-- Revert only the functions. Never restore old balances over new transactions.
begin;
lock table pv.loans,pv.entries,pv.requests in share row exclusive mode;
do $restore$
declare fn record;
begin
  if exists(select from pv.loans where id not in (select id from pv_backup_011.loans))
     or exists(select from pv_backup_011.loans where id not in (select id from pv.loans)) then
    raise exception 'Loans have changed since installation. Review these records before rollback.';
  end if;
  for fn in select definition from pv_backup_011.functions loop
    execute fn.definition;
  end loop;
end $restore$;
commit;
select strpos(pg_get_functiondef('public.pv_desk(text,uuid,integer,text)'::regprocedure),'loan_dates')=0 as restored;
