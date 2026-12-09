# Sprint 4 overpayment acceptance — P-36 / T-11

**Verified 7 Dec 2026 (Asia/Beirut)** · **Reviewer** Mohammad · **Requirement** R4 (BR-09)

Verification used PostgreSQL 17.12 on a disposable loopback `routebook_test` database. All four migrations were applied in order, from `0001_staff_profiles.sql` through `0004_verified_opening_balance.sql`. This run covers the overpayment case in PRD §6, TDD §8.4, and the API-11 excess rule. P-35 covers the opening-debt scenario in the first paragraph of §8.4. [PRD §6](../../RouteBook_PRD_v1.1.md#6-end-to-end-mvp-acceptance-test) · [TDD §8.4](../../RouteBook_TDD_v1.1.md#84-prd-v11-account-and-excess-acceptance-tests) · [API-11](../../RouteBook_TDD_v1.1.md#api-11---correct-invoice-quantity) · [P-35 evidence](sprint4-p35-customer-account.md)

## Execution results

| Command | Result |
| --- | --- |
| `npm run test:integration -- reconciliation` before edits | 11 passed in 1 file |
| `npm run test:integration -- reconciliation` after edits | 11 passed in 1 file, including the expanded T-11 |
| `npm run test:integration` | 50 passed in 7 files |
| `npm test` | 802 passed in 69 files |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |

Captured baseline output

```text
npm notice run routebook@0.1.0 test:integration
npm notice run vitest run --config vitest.integration.config.ts reconciliation

 RUN  v3.2.7 C:/Users/USER/Desktop/techtalks-routebook

 ✓ tests/integration/reconciliation.integration.test.ts (11 tests) 1306ms

 Test Files  1 passed (1)
      Tests  11 passed (11)
   Start at  15:49:24
   Duration  3.34s (transform 401ms, setup 484ms, collect 732ms, tests 1.31s, environment 0ms, prepare 295ms)
```

## TDD §8.4 and API-11 excess-rule coverage

| Expectation | Assertion and evidence |
| --- | --- |
| Start with zero opening debt and 100 bottles on an open day. Invoice 20 at 100 cents each and receive 2,000 cents. | The pre-correction invoice read checks the open state, quantity, unit price, and paid total. The reconciliation read checks zero opening debt, zero signed balance, 80 bottles left, 2,000 cents of cash, and `reviewRequired: false`. [T-11 setup checks](../../tests/integration/reconciliation.integration.test.ts#L291) |
| Correct 20 bottles to 15. Return a 1,500-cent total, 85 bottles, and unchanged paid and cash totals of 2,000 cents. | T-11 checks the correction response and stored line quantity. The invoice read confirms the historical 100-cent unit price. The reconciliation preview confirms 85 bottles and 2,000 cents of collected cash. [Correction response](../../tests/integration/reconciliation.integration.test.ts#L344) · [Invoice and preview reads](../../tests/integration/reconciliation.integration.test.ts#L417) |
| Derive zero outstanding, a signed balance of −500 cents, and 500 cents pending review. | The correction response asserts the signed and clamped amounts and `reviewRequired: true`. The invoice, account, and reconciliation reads independently confirm their excess fields and flags. The account label is `excess pending review`. [T-11 readback checks](../../tests/integration/reconciliation.integration.test.ts#L417) |
| Preserve the original payment and its timestamp. | T-11 compares the PostgreSQL row before correction, after correction, after the exact retry, and after closing. There is one payment with the same ID, invoice ID, 2,000-cent amount, receiving driver ID, and timestamp. Invoice readback also compares the payment history. [Payment snapshot](../../tests/integration/reconciliation.integration.test.ts#L301) · [Comparison after correction](../../tests/integration/reconciliation.integration.test.ts#L401) |
| Replay the correction once with the original payload and key. Keep one audit row and preserve the financial state. | The replay body equals the original response. The audit row still identifies the supervisor, the 20-to-15 change, the reason, and version 3. Stock, payments, invoice details, customer account, and the day preview match their pre-retry snapshots. The supervisor receipt returns the original response. [T-11 replay checks](../../tests/integration/reconciliation.integration.test.ts#L464) |
| Preserve the flag and financial values after closing. | The same T-11 scenario closes with 85 bottles and 2,000 cents counted. The saved reconciliation reports zero differences and the same customer totals and review flag. Invoice and account reads still show the excess. The separate multi-line and multi-payment test also verifies the flag in the saved closing preview. [T-11 close and readback](../../tests/integration/reconciliation.integration.test.ts#L489) · [Multi-payment close](../../tests/integration/reconciliation.integration.test.ts#L639) |
| Display pending review on the three screens and provide no dismiss, refund, or apply-credit action. | The browser observations are recorded below. Existing component tests also check the supervisor invoice correction result, the account alert and invoice link, and the reconciliation preview values and controls. [Invoice component test](../../src/app/supervisor/invoices/%5Bid%5D/invoice-client.test.tsx#L342) · [Account component test](../../src/app/customers/%5Bid%5D/account/customer-account-client.test.tsx#L93) · [Reconciliation component test](../../src/app/supervisor/reconciliation/reconciliation-client.test.tsx#L223) |

The MVP schema has no refund, credit-allocation, or dedicated excess-review status table or field. Payments store positive cents. The correction transaction changes quantity and revisions, writes one audit row, and saves its operation receipt. Invoice and account reads derive excess from persisted amounts. Closing stores cash and stock counts and derives the displayed customer review flag from current invoice and payment data. The before-and-after row and balance checks verify that the original payment was retained and the excess stayed on the corrected invoice. [Core schema](../../db/migrations/0002_routebook_core.sql#L111) · [Correction writes](../../src/lib/invoices/postgres-correction.ts#L139) · [Invoice totals](../../src/app/api/invoices/%5Bid%5D/route.ts#L186) · [Account totals](../../src/lib/db/customer-account.ts#L67) · [Closing read](../../src/lib/reconciliation/postgres-reconciliation.ts#L274)

## Browser verification

Inspected the unchanged Next.js screens in Chrome 158.0.8127.108 as a synthetic supervisor. A loopback authentication fixture supplied the staff identities. The sale, payment, and closing requests used the real local APIs and the migrated PostgreSQL database. The quantity correction was submitted from the supervisor invoice screen.

| Screen | Observed result |
| --- | --- |
| Supervisor invoice `/supervisor/invoices/{id}` | `RB-000158` showed **Excess payment pending supervisor review** for $5.00. The correction confirmation showed 20 → 15 bottles, 85 still available, $15.00 total, $20.00 paid, and $0.00 outstanding. The invoice showed one payment and one correction. After closing, the read-only invoice still showed the $5.00 flag. |
| Customer account `/customers/{id}/account` | Cedar Market showed $0.00 opening debt, −$5.00 account balance, $0.00 unpaid, and $5.00 **Excess pending review**. The invoice row was marked **Pending review**. One dated $20.00 payment linked to `RB-000158`. Reopening the account after close showed the same history and totals. |
| Reconciliation `/supervisor/reconciliation?vanDayId={id}` | The open preview showed 85 bottles, $20.00 expected cash, a −$5.00 signed balance, $0.00 outstanding, and $5.00 **Excess pending review**. The saved view showed `CLOSED · saved`, 85 expected and counted, $20.00 expected and counted, and zero differences. The customer review flag remained visible. |

The rendered controls on all three screens had no dismiss, refund, or apply-credit action. The screens described the amount as pending review. No screen defect or P-36 blocker was found. The browser check used local test authentication and the supervisor views.
