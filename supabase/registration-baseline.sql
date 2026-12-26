-- Planet Victory kzugossbfbvbhfurrthx. Empty backup before 003.
-- All nine counts returned zero. Schema backup: 119af23, migrations 001 and 002.
select (select count(*) from auth.users) logins,(select count(*) from pv.staff) staff,
  (select count(*) from pv.branches) branches,(select count(*) from pv.groups) groups,
  (select count(*) from pv.clients) clients,(select count(*) from pv.loans) loans,
  (select count(*) from pv.requests) requests,(select count(*) from pv.entries) entries,
  (select count(*) from pv.events) events;
