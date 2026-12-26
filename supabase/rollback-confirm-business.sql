begin;
lock table auth.users,pv.pending_business in share row exclusive mode;
do $$ begin
  if exists(select from pv.pending_business) then
    raise exception 'Pending registrations exist. Preserve them before rollback.';
  end if;
end $$;
drop trigger pv_confirm_business on auth.users;
drop function pv.finish_business(),public.pv_prepare_business(text,text,text,text);
drop table pv.pending_business;
commit;
