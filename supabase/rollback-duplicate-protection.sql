begin;
-- Restore the previous functions without reverting any business activity.
lock table pv.groups,pv.clients,pv.requests,pv.loans,pv.entries,pv.events,pv.items,pv.office in share row exclusive mode;
do $restore$ declare fn record;
begin
  for fn in select definition from pv_backup_013.functions loop execute fn.definition; end loop;
end $restore$;
drop trigger pv_valid_id on pv.clients;
drop trigger pv_flag_request on pv.requests;
drop index pv.pv_client_id_key,pv.pv_group_name_key,pv.pv_old_loan_key,pv.pv_member_phone,pv.pv_member_name,pv.pv_loan_match;
drop function public.pv_receipt(uuid),public.pv_review(uuid,jsonb,jsonb,jsonb),
  pv.check_member(pv.staff,pv.clients,jsonb),pv.check_approval(pv.staff,pv.requests,jsonb),
  pv.check_import(uuid,jsonb),pv.entry_matches(uuid,jsonb),pv.flag_request(),pv.valid_id(),
  pv.require_review(pv.staff,jsonb,jsonb),pv.match_ids(jsonb),pv.matches(uuid,text,jsonb,uuid),
  pv.member_matches(pv.staff,jsonb),pv.phone_key(text),pv.id_key(text);
commit;
select to_regprocedure('public.pv_receipt(uuid)') is null as restored;
