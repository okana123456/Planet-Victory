begin;
lock table pv.groups,pv.clients,pv.items,pv.loans,pv.entries,pv.requests in share row exclusive mode;
do $restore$ declare fn record;
begin
  for fn in select definition from pv_backup_012.functions loop execute fn.definition; end loop;
end $restore$;
drop trigger pv_clean_group on pv.groups;
drop trigger pv_clean_client on pv.clients;
drop trigger pv_clean_item on pv.items;
drop trigger pv_clean_loan on pv.loans;
drop trigger pv_clean_loan_request on pv.requests;
drop index pv.pv_items_name_lookup,pv.pv_groups_name_lookup;
drop function pv.clean_names(),pv.name_key(text),pv.name_text(text);
commit;
select to_regprocedure('pv.name_key(text)') is null as restored;
