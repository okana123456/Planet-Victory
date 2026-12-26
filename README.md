# Planet Victory

The browser app uses the Planet Victory Supabase project `kzugossbfbvbhfurrthx`. Serve the four files `index.html`, `style.css`, `app.js`, and `connection.js` over HTTPS. The key in the browser is publishable. Access requires a signed-in, active staff member. Never use a service role key in the browser.

## Local sample and tests

Use Node 24 and run `npm install`, then `npm test`. Run `npm run demo` and open http://127.0.0.1:4173/ for the sample workspace. This server uses an in-memory database and resets on restart. With a fresh demo running, `node tests/browser.mjs` checks the main workflow in Chrome.

## First setup

1. Run `supabase/preflight.sql` in the correct project. The initial empty baseline is 0, 0, 0, true. Stop if the baseline has changed. Run both scripts in `supabase/migrations` once in numerical order as postgres, then verify with `supabase/verify.sql`. Expect 0, 0, 0, 8, 8, 1, true, false, false. The job applies available excess at midnight Kenya time. The client account and approval workflow also settle due amounts when opened.
2. Create the first administrator's email/password login in Supabase Auth. Verify the identity, then provision that one UUID with the following SQL, replacing both placeholders. The employee screen links existing Auth logins to an office assistant or officer role and branch.
   ```sql
   insert into pv.staff(id,name,role)
   values ('<verified Auth UUID>','<administrator name>','admin');
   ```
3. The super admin creates branches, the office assistant creates groups, and the officer registers clients. The super admin can perform each role. New client registration records receipt of KSh 50. For migration, the super admin can register an existing client without collecting that fee again.
4. Before importing, reconcile the source file against the existing client references and save a backup. Use tab-separated rows without a header, up to 500 per batch. Columns are loan reference, client reference, item, opening balance, weekly payment, existing arrears, and next future due date (YYYY-MM-DD). Review the totals before committing. Verify the saved rows by unique loan reference against the source. Duplicate references abort the whole batch.
5. The empty-install rollback is only for a fresh installation. It stops if any application records are present. After onboarding, use a verified backup and a scoped recovery plan.

## Accounting

The 30% deposit and 5% processing fee both come from available savings. The fee is posted to charges. The deposit reduces the loan principal. Flat interest is calculated on the full price using 5% per month divided by four, multiplied by price divided by weekly instalment. The 48-week limit uses the full price plus interest, as in Prime Braidox. Weekly collections start on the next group meeting day. Extra payments remain in the client's excess account until due. The system applies credit to the oldest due loan first. The current dashboard displays up to 25 clients at a time and up to 50 pending requests.
