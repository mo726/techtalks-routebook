# Sprint 4 customer account acceptance — P-35 / T-15

**Verified 7 Dec 2026 (Asia/Beirut)** · **Reviewer** Mohammad · **Requirements** R1, R3, R4, R5

Verification used PostgreSQL 17.12 on a disposable loopback `routebook_test` database. All four migrations were applied in order, from `0001_staff_profiles.sql` through `0004_verified_opening_balance.sql`. The scope follows the additional customer account scenario in [PRD §6](../../RouteBook_PRD_v1.1.md#6-end-to-end-mvp-acceptance-test) and [TDD §8.4](../../RouteBook_TDD_v1.1.md#84-prd-v11-account-and-excess-acceptance-tests).

## Execution results

| Command | Result |
| --- | --- |
| `npm run test:integration -- customer-account` before edits | 5 passed in 1 file, including T-15 |
| `npm run test:integration -- customer-account` after edits | 5 passed in 1 file, including T-15 |
| `npm run test:integration` | 50 passed in 7 files |
| `npm test` | 802 passed in 69 files |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |

Captured baseline output

```text
npm notice run routebook@0.1.0 test:integration
npm notice run vitest run --config vitest.integration.config.ts customer-account

 RUN  v3.2.7 C:/Users/USER/Desktop/techtalks-routebook

 ✓ tests/integration/customer-account.integration.test.ts (5 tests) 967ms
   ✓ P-25 customer balances and account history on PostgreSQL > traces opening debt, sale and two independent payments through both endpoints (T-15)  357ms

 Test Files  1 passed (1)
      Tests  5 passed (5)
   Start at  15:29:19
   Duration  2.46s (transform 285ms, setup 229ms, collect 642ms, tests 967ms, environment 0ms, prepare 142ms)
```

## TDD §8.4 acceptance coverage

| Expectation | Assertion and evidence |
| --- | --- |
| Supervisor verifies 3,000 cents of opening debt with a legacy reference | T-15 seeds verified debt. T-16, “stores $30 with server provenance, leaves day cash alone, and returns the original receipt,” calls the supervisor verification route and asserts the source, verifier, timestamp, persisted values, and unchanged day cash. [T-16](../../tests/integration/opening-balance.integration.test.ts#L152) |
| A 2,000-cent invoice and two separate 1,000-cent payments | T-15 posts one sale and two payment requests with distinct keys. The second payment uses version 2 from the first receipt. The two receipt IDs match the two stored payment IDs. [T-15](../../tests/integration/customer-account.integration.test.ts#L281) |
| Customer balance progresses `3000 → 5000 → 4000 → 3000`. Invoice outstanding progresses `2000 → 1000 → 0` after the invoice is posted. | `assertTotals` checks each checkpoint against both customer endpoints. The invoice history also checks paid and outstanding cents. [T-15](../../tests/integration/customer-account.integration.test.ts#L269) |
| One invoice and two payment history entries with correct dates, amounts, and invoice linkage | T-15 compares the invoice date with PostgreSQL at sale and settlement, matches payment dates and amounts to persisted rows by receipt ID, and checks the invoice ID and number on each entry. T-18 separately asserts `sameTimestamp` and `older.invoiceId` in closed-day history, plus deterministic ordering and independent pagination. [T-15](../../tests/integration/customer-account.integration.test.ts#L333) · [T-18](../../tests/integration/customer-account.integration.test.ts#L375) |
| Opening debt and provenance stay intact. Day cash excludes opening debt. | `openingDebt` matches the supervisor account at each checkpoint. The reconciliation preview returns `0` after verification and `2000` after both payments. [T-15](../../tests/integration/customer-account.integration.test.ts#L263) |
| Exact payment retries create no additional payment records or cash | T-15 resends each original key, 1,000-cent payload and invoice version. Each returns its original receipt. Both PostgreSQL payment rows, the account and balance responses, and `2000` cents of collected cash match the pre-retry snapshots. The final history contains exactly two distinct payments. [T-15](../../tests/integration/customer-account.integration.test.ts#L340) |
| Separate overpayment scenario in the second paragraph of §8.4 | T-11 covers a correction from 20 to 15 bottles after a 2,000-cent payment. It asserts a 1,500-cent invoice, 85 bottles, zero outstanding, a −500-cent signed balance and 500 cents under review. The original payment remains intact, the retry leaves the invoice, payment and account snapshots identical, and a separate closing test preserves the review flag and collected cash in the saved preview. [T-11](../../tests/integration/reconciliation.integration.test.ts#L289) · [Saved closing preview](../../tests/integration/reconciliation.integration.test.ts#L550) |

The existing excess-review component tests check the invoice correction result and absence of refund/apply-credit controls, the account alert and its invoice link, and the reconciliation preview’s 85 bottles, $20 cash, and $5 pending review. The paired browser check below covers the T-15 account scenario. [Invoice test](../../src/app/supervisor/invoices/%5Bid%5D/invoice-client.test.tsx#L342) · [Account test](../../src/app/customers/%5Bid%5D/account/customer-account-client.test.tsx#L93) · [Reconciliation test](../../src/app/supervisor/reconciliation/reconciliation-client.test.tsx#L223)

## Customer account browser check

Opened `/customers/{id}/account` in Chrome 158.0.8127.108 as a synthetic supervisor. A local authentication fixture supplied Supabase identities. The unchanged Next.js application used the real account, balance, and reconciliation APIs and the same migrated PostgreSQL database. The fixture exercised the verification, sale, and payment routes for Cedar Market.

| Checkpoint | Opening debt | Account balance | Unpaid invoices | Invoice rows | Payment rows | API day cash |
| --- | --- | --- | --- | --- | --- | --- |
| Opening debt verified | $30.00 | $30.00 | $0.00 | 0 | 0 | $0.00 |
| Invoice posted | $30.00 | $50.00 | $20.00 | 1 | 0 | $0.00 |
| First payment | $30.00 | $40.00 | $10.00 | 1 | 1 | $10.00 |
| Second payment | $30.00 | $30.00 | $0.00 | 1 | 2 | $20.00 |

The settled screen showed `RB-000580` once with $20.00 total, $20.00 paid, and $0.00 outstanding. Both dated $10.00 payment rows linked to that invoice. The history dates matched the API timestamps at the screen’s minute precision. The opening balance panel continued to show `Verified paper ledger`, `P-35 QA Supervisor`, and `Dec 7, 2026, 3:35 PM`.

No P-35 blockers remain. Live Supabase authentication and the separate RB-62 Playwright journey were outside this check. The overpayment scenario was verified through the existing integration and component assertions cited above.
