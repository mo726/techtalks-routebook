# RouteBook

RouteBook is a Next.js App Router application with TypeScript and Tailwind
CSS 4. The domain work includes exact money arithmetic, validation schemas,
and payment service logic.

## Getting started

Node.js 24 is the supported runtime (see `.nvmrc`).

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to view the app.

The project uses the Next.js App Router, TypeScript, and Tailwind CSS 4.

## Authentication setup

1. Copy `.env.example` to `.env.local` and fill in the Supabase project URL,
   publishable key, and a PostgreSQL connection string for `DATABASE_URL`.
   The database login must be a restricted runtime user with membership in
   `routebook_runtime`, not a database owner or Supabase service-role key.
   Keep database credentials server-side; do not use a `NEXT_PUBLIC_` prefix.
   Production also requires `DATABASE_SSL_CA`, the Supabase database CA
   certificate, so TLS can be verified without disabling certificate checks.
2. Set `APP_ORIGIN` to the exact origin serving the app. Generate a unique
   `CSRF_SECRET` with at least 32 random bytes, for example:

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

3. Apply the SQL files in `db/migrations` to the Supabase database in numeric order.
   The migrations add the customer, product, van-day, sales, payment,
   reconciliation, opening-balance verification, and idempotency schema with
   constraints and indexes.
4. An administrator creates staff users in Supabase Auth, then provisions each
   user in `routebook.staff_profiles` with the Auth user UUID, display name,
   and either `DRIVER` or `SUPERVISOR` role. There is no public registration
   or in-app role editor.
5. Start the app with `npm run dev`. Staff sign in at `/login`.

The driver workspace includes assigned visits at `/driver/visits` and current
van stock at `/driver/stock` for drivers with an open van day. These pages read
only data for the signed-in driver. Supervisors prepare van days at
`/supervisor/van-days`; the older `/supervisor/van-load` path redirects there.

## Shared UI components

Reusable UI primitives are exported from `src/components/ui`: `Button`,
`Input`, semantic responsive table components, `Alert`, `LoadingState`,
`ErrorState`, and `EmptyState`. They provide consistent styling and accessible
labels, status announcements, validation descriptions, and retry actions.

The app reads the staff profile through its server-side `DATABASE_URL`
connection. Keep the `routebook` schema private from the Supabase Data API.
The migrations grant `routebook_runtime` only the privileges needed by the
current schema, with posted payments, corrections, and reconciliation records
not updateable or deletable by the runtime role. Future migrations must grant
only the specific privileges the app needs.

Future van-day mutation handlers should use
`src/lib/db/van-day-transaction.ts` for the shared transaction, row lock, and
idempotency-receipt flow. The helper does not create business API routes or
pages; each handler remains responsible for authorization and its domain
validation.

## Van-day API

The supervisor van-day API is database-backed:

- `GET /api/van-days` lists van days; drivers see only their own, while
  supervisors also receive active driver choices. Lists accept `cursor` and
  `limit` (25 by default, maximum 100).
- `POST /api/van-days` creates a PREPARING day for an active driver.
- `GET` and `POST /api/van-days/{id}/visits` read visits within the caller's
  scope or append an active customer visit while the day is PREPARING.
- `PUT /api/van-days/{id}/load` replaces the complete load only while the day
  is PREPARING and requires the current `expectedRevision`.
- `POST /api/van-days/{id}/open` opens a PREPARING day with the current
  `expectedRevision`, an active driver, and at least one loaded product.
- `GET /api/van-days/{id}/stock` returns opening and available stock. Drivers
  can read only their assigned day; supervisors can read any day. Available
  quantities are derived from opening load minus invoice-line quantities, so
  invoice corrections are reflected. The driver workspace continues to use
  `GET /api/driver/stock` for the driver's current open day.

All writes require same-origin CSRF validation and a UUID `Idempotency-Key`.
Day updates lock the van-day row and commit their operation receipt atomically.
The read endpoints are private and non-cacheable.

## Resetting the disposable demo database

`npm run seed` creates synthetic demo records: a supervisor, a driver, Cedar
Market with a zero opening balance, Bottle at $1.00, and one `PREPARING` van
day assigned to the driver. The script is additive, not a destructive reset:
it does not delete sales, reset balances, or change existing account passwords.
For a clean baseline, use a **new disposable DEMO Supabase project/database**
(or restore it from a clean snapshot) before seeding. Never use production, a
shared project, or a database containing data you need to keep.

1. Create a separate demo Supabase project and apply every SQL migration in
   numeric order to its empty database. In PowerShell, with `psql` installed:

   ```powershell
   # Load this from your private credential store for the demo project.
   # Do not put a real URL in a committed file or command transcript.
   $env:MIGRATION_DATABASE_URL = "<demo-only migration URL>"

   Get-ChildItem .\db\migrations\*.sql | Sort-Object Name | ForEach-Object {
     psql $env:MIGRATION_DATABASE_URL -v ON_ERROR_STOP=1 -f $_.FullName
     if ($LASTEXITCODE -ne 0) { throw "Migration failed: $($_.Name)" }
   }
   ```

2. Copy `.env.example` to `.env.local` and set values for this demo project
   only:
   - `MIGRATION_DATABASE_URL`: elevated connection string for
     `db.<project-ref>.supabase.co`, or the Supabase pooler with a
     `postgres.<project-ref>` username.
   - `NEXT_PUBLIC_SUPABASE_URL`: the demo project's URL.
   - `SUPABASE_SERVICE_ROLE_KEY`: from the demo project's dashboard. The seed
     script alone uses it to create Auth users; keep it in the git-ignored
     `.env.local`, never in the app runtime.
   - `E2E_DEMO_PROJECT_REF`: the project ref from the Supabase URL.
   - `E2E_DEMO_CONFIRM`: exactly `YES-I-UNDERSTAND-DEMO`.
   - `SEED_STAFF_PASSWORD`: a private password for newly created demo accounts.
     The seed script does not print it. Existing accounts keep their existing
     passwords.
3. Verify the project ref and database host, then run `npm run seed`. It refuses
   production mode, missing confirmation, a project-ref mismatch, and a
   database host that does not match the confirmed project.
4. Start with `npm run dev`, then sign in at `/login` using
   `seed.supervisor@example.com` or `seed.driver@example.com` with the private
   `SEED_STAFF_PASSWORD`. Override the emails with `SEED_SUPERVISOR_EMAIL` and
   `SEED_DRIVER_EMAIL` if required.

To also assign Cedar Market as visit 1, load 100 bottles and open the day, so
`/driver/visits` and `/driver/stock` show data right away, run:

```bash
npm run seed -- --open-day
```

The script is additive and safe to re-run, but re-running does not make the
database clean. For the demo journey, use a fresh project baseline and leave
the van day `PREPARING`; do not pass `--open-day`, because the presenter should
assign the visit, load the van, and open the day in the UI.

## Playwright end-to-end test (T-03)

The T-03 browser test follows the Cedar Market journey from the TDD section 8.3
and PRD section 6. It needs a **disposable DEMO Supabase project** with the
migrations applied. Never point it at production or a database with data you
need to keep: the flow creates a van day, invoice, payment, correction, and
closing record. The test does not clean these records up.

Use a new `E2E-...` van code for each run in a clean disposable DEMO project.
Set the environment in PowerShell, seed, then run Playwright:

```powershell
$env:E2E_DEMO_PROJECT_REF = "your-demo-project-ref"
$env:E2E_DEMO_CONFIRM = "YES-I-UNDERSTAND-DEMO"
$env:APP_ORIGIN = "http://127.0.0.1:3000"
$env:SEED_STAFF_PASSWORD = "your-demo-staff-password"
$env:SEED_VAN_CODE = "E2E-20261209-A1"
npm run seed
npm run test:e2e
```

The project ref must match the host in `NEXT_PUBLIC_SUPABASE_URL` and the
database host in `MIGRATION_DATABASE_URL`. Local runs start a local development
server. Remote runs require HTTPS and the explicit
`E2E_ALLOW_REMOTE_ORIGIN=YES-I-UNDERSTAND-REMOTE-DEMO` opt-in shown below.
The seed and app use `SEED_SUPERVISOR_EMAIL` and `SEED_DRIVER_EMAIL` when set,
or their documented `seed.*@example.com` defaults. Confirm those accounts
exist and use the supplied password before running. If a run stops partway
through, use a new van code and restore a clean demo customer/database before
retrying; the seed is additive and does not reset invoices or balances.

The test checks the guest redirect, unauthenticated API status and cache headers,
sign-in for both roles, sign-out, visible stock, sale, payment, correction,
account, and closing results, as well as driver correction authorization and
same-key correction replay. On completion, Playwright writes its HTML report to
`playwright-report/`; failed-run screenshots and traces go to `test-results/`.

To run this flow against the deployed demo, set the following in PowerShell
after confirming `APP_ORIGIN` is the disposable DEMO deployment and the local
`.env.local` values point to that same demo Supabase project:

```powershell
$env:APP_ORIGIN = "https://<demo-domain>"
$env:E2E_ALLOW_REMOTE_ORIGIN = "YES-I-UNDERSTAND-REMOTE-DEMO"
$env:E2E_DEMO_CONFIRM = "YES-I-UNDERSTAND-DEMO"
$env:SEED_VAN_CODE = "E2E-<fresh-unique-code>"
npm run test:e2e
```

Remote runs require HTTPS and both explicit demo confirmations. They do not
start a local web server. The flow writes and closes demo data; use only a
disposable DEMO project and restore a clean baseline before repeating it.

## RB-69 Vercel and Supabase demo deployment

**Status: Production deployment is live; RB-69 acceptance is incomplete.** The
public demo is at <https://techtalks-routebook-three.vercel.app>. Vercel is set
to Node.js 24.x. The demo Supabase project has migrations through 0004, a
restricted runtime login that inherits `routebook_runtime`, and the `routebook`
schema is not exposed through the Data API. Production has
`DATABASE_URL`, `DATABASE_SSL_CA`, `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `APP_ORIGIN`, and `CSRF_SECRET` set;
the migration URL and service-role key are not configured in Vercel. The
Vercel team is on the Hobby plan ($0/month, for personal and non-commercial
use; [plan limits](https://vercel.com/docs/plans/hobby)). The Supabase project
is documented as Free ($0/month); Free projects have no automatic backups and
can pause after a week of inactivity ([Supabase plans](https://supabase.com/pricing),
[backup policy](https://supabase.com/kb/faqs/platform/free-plan-backups)).
Confirm the intended TechTalks demo use fits Vercel Hobby; otherwise choose a
suitable paid plan. A live check on 2026-12-18 verified `/` redirects to
`/login`, while `/login` and `/api/csrf` return 200. `/api/me` and `/api/van-days`
return 401 with
`private, no-store` caching. A synthetic invalid sign-in reaches Supabase Auth
and returns 401. The verified database TLS connection can read the staff
profile schema. Live sign-in and sign-out checks on 2026-12-18 passed for the
supervisor and driver accounts. Cedar Market and Bottle synthetic catalog
records were added using the supervisor API. Each of the three active driver
profiles already has an active van day; the supplied driver is on an OPEN day.
Do not reuse or close those days for T-03. Run the Cedar Market flow in a clean
disposable demo project with a seeded driver and an unused E2E van code. A
separate-database backup/restore rehearsal and Mostafa's settings review remain
pending.

### Supabase setup

1. Create a Supabase project dedicated to synthetic RouteBook demo data. Record
   its plan, database connection limits, backup/restore options, and expected
   cost with the team; these depend on the selected account and plan.
2. Before each data-changing migration on an existing demo database, export or
   back up that database. Restore a backup into a **separate** database and
   verify it before relying on the backup. Apply `db/migrations/0001` through
   `0004` in numeric order to the demo project.
3. Use the Supabase SQL editor to create a dedicated login role with a unique
   password held in a private credential store, then grant it membership in
   `routebook_runtime`. Do not use the project owner or a service-role key as
   the application's database login. Configure `DATABASE_URL` with this role
   using the Supabase pooler (username format
   `routebook_runtime_login.<project-ref>`), and verify a login can read and
   write through the intended role only. Replace the password placeholder
   below with a unique secret in the private SQL editor session; never save the
   real statement in this repository or Jira:

   ```sql
   CREATE ROLE routebook_runtime_login LOGIN INHERIT
     PASSWORD '<unique-secret-set-privately>';
   GRANT routebook_runtime TO routebook_runtime_login;
   ```
4. In Supabase Data API settings, confirm that `routebook` is **not** an
   exposed schema. Keep `anon` and `authenticated` without access to it.
   Disable automatic exposure of newly created tables.
5. From a trusted local machine, provision only synthetic users and records
   with `npm run seed`. The elevated `MIGRATION_DATABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY` belong only in the ignored local `.env.local`;
   never add either to Vercel. Keep the seeded password private. If either
   `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY` was previously added to
   Vercel, rotate or revoke it at Supabase; deleting its Vercel variable alone
   does not invalidate the credential.

### Vercel setup

1. Import `mo726/techtalks-routebook` into the authorized Vercel team. Set the
   project Node.js version to 24, matching `.nvmrc`, and deploy the reviewed
   `main` commit.
2. Configure these Production environment variable **names** for the demo
   deployment. Never commit or share their values:
   - `DATABASE_URL` — restricted runtime role via Supabase pooler.
   - `DATABASE_SSL_CA` — Supabase database CA certificate (PEM), not a secret.
   - `NEXT_PUBLIC_SUPABASE_URL` — the demo project's URL.
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — the demo project's publishable
     key.
   - `APP_ORIGIN` — exact HTTPS origin of the deployed app, with no path.
   - `CSRF_SECRET` — newly generated random value with at least 32 bytes.
3. Do not configure `MIGRATION_DATABASE_URL` or
   `SUPABASE_SERVICE_ROLE_KEY` in Vercel. Confirm Vercel deployment/build logs
   contain no credentials.
4. The verified Production URL is <https://techtalks-routebook-three.vercel.app>.

### Release smoke test and recovery

Run the remote Playwright command above with a fresh `E2E-...` van code and a
clean disposable database. Record the date, deployment URL, commit, result, and
any deviations in the RB-69 Jira issue. The test verifies both staff roles,
guest access, sign-out, the Cedar Market flow (100 loaded, 20 sold, $15 paid,
80 stock and $5 due; corrected to 15 sold, 85 stock and $0 due; close with 85
stock and $15 cash), protected API status/cache headers, and correction
authorization. Do not write passwords or tokens into the Jira record.

The unauthenticated and authenticated production sign-in checks on
2026-12-18 passed as recorded above. The full T-03 scenario remains pending
because all existing driver days are active; use a clean disposable database
rather than changing production van days.

For application rollback, use Vercel's deployment history to promote the
previous known-good deployment and verify its environment settings. For a
database rollback, restore the latest export into a separate Supabase project,
verify it there, and only then plan a controlled switch; never experiment with
restores against the active project. Record the restore test date and the
chosen plan's limits/cost before marking RB-69 complete.

## Final demo and accessibility review (RB-68)

Use the [five-minute demo script](docs/demo-script.md) for the Cedar Market
journey. The current review evidence and outstanding live checks are recorded
in [RB-68 accessibility and demo readiness](docs/qa/rb68-accessibility-demo-readiness.md).
Only mark the accessibility and demo portions complete after recording the
360px/200% zoom and keyboard checks, running the chosen accessibility checker
on the authenticated screens, and rehearsing the script against the disposable
DEMO database.

## Money and payments


Exact currency arithmetic, invoice validation, and payment service logic are
implemented in `src/lib/money` and `src/lib/payments`. The accompanying
README files describe their supported operations and constraints.

### Customer balance and account API

Both endpoints return `{ success: true, data }` with exact decimal-string cents
and send `Cache-Control: private, no-store`.

| Endpoint | Fields in `data` |
| --- | --- |
| `GET /api/customers/{id}/balance` | `signedBalanceCents`, `invoiceOutstandingTotalCents`, `excessPendingReviewTotalCents`, `reviewRequired`, `balanceLabel` |
| `GET /api/customers/{id}/account` | All balance fields, plus `customerName`, `customerLocation`, `openingBalanceCents`, `invoices`, `payments`, `nextInvoiceCursor`, and `nextPaymentCursor` |

The account endpoint includes supervisor-only opening-balance provenance:
`openingBalanceSource`, `openingBalanceVerifiedBy`, `openingBalanceVerifiedByName`,
and `openingBalanceVerifiedAt`. Drivers receive none of those provenance fields,
and can read only customers assigned to their currently open van day. Invoice and
payment history can be paged independently with `invoiceCursor` and
`paymentCursor`; each list defaults to 25 rows and accepts up to 100.

With a negative signed balance, `balanceLabel` is `excess pending review`. For
other balances it is `null`. `reviewRequired` indicates excess on any invoice,
including when the signed account balance is positive.

- An invoice has `id`, `invoiceNumber` (such as `RB-000001`), `createdAt`,
  `totalCents`, `paidCents`, `balanceCents`, `outstandingCents`,
  `excessPaymentCents`, and `reviewRequired`.
- A payment has `id`, `invoiceId`, `invoiceNumber`, `receivedAt`, and
  `amountCents`. Dates are UTC ISO 8601 strings.
- The account accepts `invoiceCursor` and `invoiceLimit` for invoices, and
  `paymentCursor` and `paymentLimit` for payments. Each list defaults to 25
  rows, accepts up to 100, and sorts newest first with descending ID as the
  tie-breaker. Use the matching next cursor to advance a list. A `null` cursor
  means that list is exhausted. Balance totals cover the full customer history.
- Supervisors receive `openingBalanceSource`, `openingBalanceVerifiedBy` (a
  staff UUID), and `openingBalanceVerifiedAt` in the account. These values are
  `null` for unverified opening balances. Driver responses omit these fields.
  Drivers have access while the customer is assigned to their current OPEN day.

### Verify an opening balance

Supervisors can call `POST /api/customers/{id}/opening-balance` with a UUID
`Idempotency-Key`, the usual CSRF token, and this JSON body.

```json
{"amountCents":"3000","sourceReference":"Legacy ledger, page 12","verified":true}
```

The `201` response includes `amountCents`, `sourceReference`, `verifiedBy`,
and `verifiedAt` in `data`. Use a record reference free of secrets. A repeat
with the same key and input returns the original verification. A customer
with a verified opening balance or any invoice returns `409 OPENING_BALANCE_LOCKED`
for a new verification. Customers with zero debt can use the default.

### Van-day reconciliation and closing

Supervisors can use two endpoints for R5 closing.

- `GET /api/van-days/{id}/reconciliation` — supervisor preview or saved
  snapshot, read from one REPEATABLE READ transaction.
- `POST /api/van-days/{id}/close` — supervisor close with an
  `Idempotency-Key`, day lock, revision check, saved counts and signed
  differences.

Expected stock uses current invoice line quantities. Expected cash uses payments
on that day's invoices. The preview shows account balances across days, including
opening debt and excess payments awaiting review. Close records the counted and
expected figures alongside the signed differences.

The [PostgreSQL integration suite](tests/integration/README.md) covers closing,
including T-09 and T-10.

Useful checks:

```bash
npm test
npm run lint
npm run typecheck
npm run build
```

## Continuous integration

GitHub Actions runs lint, type checking, unit and component tests, and a production build for
pull requests targeting `main` and pushes to `main`. A separate job starts a disposable PostgreSQL
17 database, applies the migrations, and runs the PostgreSQL integration tests. Both jobs use only
throwaway test values and no Supabase service-role key.

## RB-69 Production demo

The demo is live at <https://techtalks-routebook-three.vercel.app> on Vercel
Node.js 24.x. It uses the synthetic-data Supabase project; migrations 0001–0004
are applied, the application database login inherits `routebook_runtime`, and
the `routebook` schema is not exposed through the Supabase Data API.

The Vercel team is on Hobby ($0/month; personal, non-commercial use only; see
[Hobby plan details](https://vercel.com/docs/plans/hobby)). The Supabase
project is documented as Free ($0/month); Free projects have no automatic
backups and may pause after a week of inactivity ([pricing](https://supabase.com/pricing),
[backup policy](https://supabase.com/kb/faqs/platform/free-plan-backups)). Confirm
the TechTalks demo use fits Vercel Hobby before sharing it externally; otherwise
choose a suitable paid plan.

Configure these names in the Vercel Production environment: `DATABASE_URL`,
`DATABASE_SSL_CA`, `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `APP_ORIGIN`, and `CSRF_SECRET`. Do not
add `MIGRATION_DATABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY` to Vercel. The
application pool verifies Postgres TLS against `DATABASE_SSL_CA`; do not turn
off certificate verification.

Production checks on 2026-12-18: Vercel reports Node.js 24.x; `/` redirects
guests to `/login`; `/login` and `/api/csrf` return 200; unauthenticated
`/api/me` and `/api/van-days` return 401 with `private, no-store` caching. A
synthetic invalid sign-in reaches Auth and returns 401. The restricted
database login can make a verified TLS connection and read the staff-profile
schema. The `routebook` Data API schema request is denied.

Authenticated smoke checks on 2026-12-18 passed for both the supervisor and
driver accounts: sign-in succeeded, `/api/me` returned 200, sign-out returned
204, and `/api/me` returned 401 afterwards. Cedar Market and Bottle synthetic
catalog records were added through the supervisor API.

RB-69 is not complete yet. All three active driver profiles already have an
active van day, and the tested driver is assigned to an OPEN day. Do not reuse
or close those days for T-03. Run the Cedar Market flow in a clean disposable
demo project with a seeded driver and an unused E2E van code. Export the
database and test restoring it into a separate database; the Supabase Free
plan has no automatic backups. Record the Vercel plan/cost and obtain Mostafa's
settings review before closing the issue.
The verified TLS pool fix was merged in [PR #33](https://github.com/mo726/techtalks-routebook/pull/33) and is part of main.
