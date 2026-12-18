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

## Seeding development data

`npm run seed` fills a development or demo database with synthetic data: a
supervisor, a driver, the customer Cedar Market (zero opening balance), the
product Bottle at $1.00, and one `PREPARING` van day (`VAN-01`, today's date in
Asia/Beirut) assigned to the driver. This is the starting state of the primary
acceptance test in the TDD (section 8.3).

1. Apply the migrations first (see Authentication setup above).
2. Add these to `.env.local`:
   - `MIGRATION_DATABASE_URL`: an elevated connection string. The runtime
     `DATABASE_URL` role cannot insert staff profiles, so it will not work.
   - `NEXT_PUBLIC_SUPABASE_URL`: the same project URL the app uses.
   - `SUPABASE_SERVICE_ROLE_KEY`: from the Supabase dashboard. Only the seed
     script uses it, to create the two Auth users. It bypasses row-level
     security, so keep it in `.env.local` (git-ignored) and never in the app's
     runtime environment.
3. Run `npm run seed`. The passwords for newly created accounts are printed
   once, or set `SEED_STAFF_PASSWORD` to choose your own.

To also assign Cedar Market as visit 1, load 100 bottles and open the day, so
`/driver/visits` and `/driver/stock` show data right away, run:

```bash
npm run seed -- --open-day
```

The script is additive and safe to re-run: it reuses records that already
exist, never deletes or overwrites business data, and leaves existing account
passwords unchanged. It refuses to run when `NODE_ENV=production`. Only point it
at development or demo Supabase projects. The seed accounts use `example.com`
addresses; override them with `SEED_SUPERVISOR_EMAIL` and `SEED_DRIVER_EMAIL`,
and use `SEED_VAN_CODE` to pick another van (for example after closing the day).

## Playwright end-to-end test (T-03)

The T-03 browser test follows the Cedar Market journey from the TDD section 8.3
and PRD section 6. It needs a **disposable DEMO Supabase project** with the
migrations applied. Never point it at production or a database with data you
need to keep: the flow creates a van day, invoice, payment, correction, and
closing record. The test does not clean these records up.

Use a new `E2E-...` van code for each run so the seed creates a fresh
PREPARING day. Set the environment in PowerShell, seed, then run Playwright:

```powershell
$env:E2E_DEMO_PROJECT_REF = "your-demo-project-ref"
$env:E2E_DEMO_CONFIRM = "YES-I-UNDERSTAND-DEMO"
$env:APP_ORIGIN = "http://127.0.0.1:3000"
$env:SEED_STAFF_PASSWORD = "your-demo-staff-password"
$env:SEED_VAN_CODE = "E2E-20261209-A1"
npm run seed
npm run test:e2e
```

The project ref must match the host in `NEXT_PUBLIC_SUPABASE_URL` loaded from
`.env.local`; the test runner rejects a non-local `APP_ORIGIN`. The seed and
app use `SEED_SUPERVISOR_EMAIL` and `SEED_DRIVER_EMAIL` when set, or their
documented `seed.*@example.com` defaults. Confirm those accounts exist and use
the supplied password before running. If a run stops partway through, use a
new van code and restore a clean demo customer/database before retrying; the
seed is additive and does not reset invoices or balances.

The test checks visible stock, sale, payment, correction, account, and closing
results, as well as driver correction authorization and same-key correction
replay. On completion, Playwright writes its HTML report to `playwright-report/`;
failed-run screenshots and traces go to `test-results/`.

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
The TLS pool fix is deployed as a Vercel CLI hotfix and must be merged to
`main` to keep future GitHub deployments in sync.
