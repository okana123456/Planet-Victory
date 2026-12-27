# Planet Victory

The browser app uses the Planet Victory Supabase project `kzugossbfbvbhfurrthx`. Serve the four files `index.html`, `style.css`, `app.js`, and `connection.js` over HTTPS. The key in the browser is publishable. Access requires a signed-in, active staff member. Never use a service role key in the browser.

## Operations upgrade for existing installations

Run only `supabase/migrations/005_operations.sql` in the Planet Victory SQL Editor after 004. This transaction locks the existing records, stores a private backup in `pv_backup_005`, checks that every existing loan and ledger row matches the backup, and returns the original totals, Verified and 19 protected tables. Refresh the app after it succeeds. To revert an unused installation, use `supabase/rollback-operations.sql`; it stops if new workflow records exist. Keep the backup private.

The super admin can add a branch and invite an employee under Staff & Permissions. Copy the 48-hour invitation link and send it to the intended employee. They must use the invited email when setting a password. Existing Supabase logins can be linked separately. The collection sheet sends one request per contribution for approval. The group report and collection sheet download as CSV. M-Pesa entries are manually recorded receipts. Matching compares the group and amount and does not post loan repayments.

## Matching forms upgrade

After 005 and 006, run `supabase/migrations/007_matching_forms.sql` once, then publish `app.js`, `connection.js` and `style.css`. The transaction backs up the affected tables to `pv_backup_007` and stops if any existing record differs. The previous app files keep working on the upgraded database. The app shows a notice until 007 has run. Admin savings, repayments and charges post immediately. Loan applications still need **Issue loan**. A posted saving, repayment or charge is corrected with **Reverse** on the member account, then entered again. Lending rules are edited under Settings and apply to new applications only.

## Officer assignments

Run `supabase/migrations/008_officer_assignments.sql` after 007. Officers then see only the groups where they are the assigned loan officer, with those members, loans, payments and requests. Its result lists every active group and flags those without an officer. Assign them under Groups > Edit. Orders and Inventory show only to staff with a related permission.

## Matching tabs

Run `supabase/migrations/009_matching_tabs.sql` once after 008, then publish `app.js` and `style.css`. The previous app keeps working on the upgraded database. Everything awaiting a decision is under **Approvals**: savings, repayments, charges, loan orders and remittances. Savings, repayments and charges can be approved in bulk. Every table reads from `pv_list`, which applies the same branch, officer and permission rules as the rest of the system. Remittances recorded by staff wait for the super admin; those recorded by the super admin are confirmed at once. Inventory can be imported from Excel (`name, category, stock, buying_price, loan_price, reorder_level`); names already in the branch are skipped. Excel files use SheetJS 0.18.5 from jsDelivr, pinned by hash and loaded only when needed.

## Dashboards

Run `supabase/migrations/010_dashboard.sql` once after 009, then publish `app.js` and `style.css`. It adds one read-only function. Collections count towards the officer assigned to the group, whoever recorded them. Interest earned is each repayment's share of the loan's interest, so all of it is earned when the loan is cleared; imported loans have no interest on record. Expected collection counts instalments falling on the chosen day, not older arrears.

## Loan dates and old balances

Run `supabase/migrations/011_loan_dates.sql` once after 010. It backs up records and functions, verifies existing rows and returns `balances_unchanged = Verified` and `loan_dates_enabled = true`. Refresh the app to see the date fields. The rollback script `supabase/rollback-loan-dates.sql` restores only functions and stops if loans were added.

Use **Enter old loan** for a running loan. Existing members have already paid registration, processing and deposit charges. Carry forward only the remaining balance, including any arrears. The optional original issue date can be today or earlier. It does not replay historical instalments. The next payment date is after today. A blank issue date defaults to the import date. Seven-column imports still work, with an optional eighth column for the original issue date.

For new loans the super admin selects the issue date at approval. It defaults to today in Kenya and cannot be in the future. The first instalment follows on the next group meeting day. A backdated issue requires sufficient savings on that date and throughout the period since then.

## Duplicate protection

Run `supabase/migrations/013_duplicate_protection.sql` once after 012 in Planet Victory. It checks existing records, keeps a private backup in `pv_backup_013` and verifies the original records before committing. Confirm `records_unchanged = Verified` and `duplicate_protection_enabled = true` before publishing the browser update. If the installation fails, the transaction rolls back. To restore the previous functions and remove the new checks, use `supabase/rollback-duplicate-protection.sql` with the previous frontend. This keeps all records entered since installation.

National IDs are compared across a business, including inactive members. Spaces and hyphens are ignored and leading zeros count. Group names are unique within a branch. Repeated old-loan references are blocked. The super admin can review matching pending or active loans and same-day payments and record a reason for a separate transaction. No posted entries are deleted.

## Local sample and tests

Use Node 24 and run `npm install`, then `npm test`. Run `npm run demo` and open http://127.0.0.1:4173/ for the sample workspace. This server uses an in-memory database and resets on restart. With a fresh demo running, `node tests/browser.mjs` checks the main workflow in Chrome.

## First setup

1. For a fresh installation, run `supabase/preflight.sql` in the correct project. The initial empty baseline is 0, 0, 0, true. Run the scripts in `supabase/migrations` once in numerical order as postgres. For an existing 002 installation, check `supabase/registration-baseline.sql` and apply only 003 to an empty database. The migration stops if business records exist. Use `supabase/rollback-businesses.sql` only before onboarding. The daily job applies available excess at midnight Kenya time.
2. Configure the registration key privately. Insert a bcrypt hash into `pv.registration(key_hash)` using a privileged connection. Keep the key and hash out of source control. Verify with `supabase/verify.sql`. Expect 0, 0, 0, 11, 11, 1, true, false, false, 1, false, true. Configure Supabase Auth email signup and allow the hosted site as a redirect URL. Choose **Create business**, enter the owner details and registration key, and confirm the email if prompted. Confirmation creates the business and its administrator automatically. Sign in with the same email and password. For an existing 003 installation, run 004 after auditing the account and use rollback-confirm-business.sql before any earlier rollback. Each login belongs to one business. The employee screen links existing Auth logins to an office assistant or officer role and branch.
3. The super admin creates branches, the office assistant creates groups, and the officer registers clients. The super admin can perform each role. New client registration records receipt of KSh 50. For migration, the super admin can register an existing client without collecting that fee again.
4. Before importing, reconcile the source file against the existing client references and save a backup. Use tab-separated rows without a header, up to 500 per batch. Columns are loan reference, client reference, item, opening balance, weekly payment, existing arrears, and next future due date (YYYY-MM-DD). Review the totals before committing. Verify the saved rows by unique loan reference against the source. Duplicate references abort the whole batch.
5. The empty-install rollback is only for a fresh installation. It stops if any application records are present. After onboarding, use a verified backup and a scoped recovery plan.

## Accounting

The 30% deposit and 5% processing fee both come from available savings. The fee is posted to charges. The deposit reduces the loan principal. Flat interest is calculated on the full price using 5% per month divided by four, multiplied by price divided by weekly instalment. The 48-week limit uses the full price plus interest, as in Prime Braidox. Weekly collections start on the next group meeting day. Extra payments remain in the client's excess account until due. The system applies credit to the oldest due loan first. The member list displays up to 25 clients at a time and up to 50 pending requests.
