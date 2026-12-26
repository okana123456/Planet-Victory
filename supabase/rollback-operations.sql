-- Only for reverting an unused 005 installation. The backup is retained.
begin;
lock table pv.office,pv.items,pv.vendors,pv.sheets,pv.sheet_lines,pv.stock_orders,pv.preferences,pv.invitations in access exclusive mode;
do $$ begin
 if exists(select from pv.office union all select from pv.items union all select from pv.vendors
  union all select from pv.sheets union all select from pv.sheet_lines union all select from pv.stock_orders union all select from pv.preferences union all select from pv.invitations)
 then raise exception 'New workflow records exist. Stop and preserve the records.'; end if;
end $$;
drop trigger pv_accept_invitation on auth.users;
drop function pv.accept_invitation();
drop trigger pv_stock_on_issue on pv.requests;
drop function pv.move_stock(),public.pv_desk(text,uuid,integer,text),public.pv_work(text,jsonb,uuid);
drop table pv.invitations,pv.sheet_lines,pv.sheets,pv.stock_orders,pv.office,pv.items,pv.vendors,pv.preferences;
drop index pv.entries_created_at_idx,pv.events_actor_created_at_idx,pv.loans_business_first_due_idx,pv.requests_client_created_at_idx;
commit;
