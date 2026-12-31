begin;
-- Roll back only before new records are posted. Never restore historical balances over live data.
lock table pv.groups,pv.clients,pv.loans,pv.entries,pv.requests,pv.events,pv.items,pv.office in share row exclusive mode;
do $restore$
declare fn record;
begin
  if exists(select from pv.events except all select from pv_backup_014.events)
    or exists(select from pv.entries except all select from pv_backup_014.entries)
    or exists(select from pv.loan_terms) then
    raise exception 'New transactions exist. Keep the current ledger and use a forward correction.';
  end if;
  for fn in select definition from pv_backup_014.functions loop execute fn.definition; end loop;
end $restore$;
drop trigger pv_receipt_guard on pv.requests;
drop index pv.pv_member_number_key,pv.pv_loan_credit,pv.pv_loan_number_key,pv.pv_meeting_receipt;
drop table pv.loan_terms;
drop function pv.term_quote(numeric,integer,uuid),pv.credit(uuid),pv.loan_number(uuid),pv.receipt_guard(),pv.member_action(pv.staff,text,jsonb,uuid);
commit;
select to_regprocedure('pv.credit(uuid)') is null as restored;
