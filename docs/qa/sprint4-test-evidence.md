# Sprint 4 Test Evidence

**Evidence date:** 2026-12-18 (Asia/Beirut). This note separates test code and CI results from manual and live acceptance checks.

## CI

- RB-60 added the GitHub Actions workflow in [PR #27](https://github.com/mo726/techtalks-routebook/pull/27). Its `checks` and `integration` jobs passed in [run 48276348635](https://github.com/mo726/techtalks-routebook/actions/runs/48276348635).
- The last fully green main-branch CI run before the RB-69 evidence-doc merge was [run 50333875081](https://github.com/mo726/techtalks-routebook/actions/runs/50333875081), on commit `2c0caa1`.
- Main commit `984032b` has a passing [integration job](https://github.com/mo726/techtalks-routebook/actions/runs/50342841364/job/155299657294). The `checks` job failed one unit test: the van-day recovery test clicked **Review and confirm opening** before the asynchronous driver/day state had enabled the control, so it could not find **Confirm and open**. RB-70 adds waits for both controls to become enabled. The complete `van-days-client.test.tsx` file then passed locally: 67 tests passed. PR #35 checks and integration jobs passed; both jobs also passed on merge commit 3d4adb0.

## Acceptance-test map

| Test | Jira / merged PR | Test source | Evidence and current limit |
|---|---|---|---|
| T-02 and T-07: reject overselling and serialize concurrent sales | [RB-61](https://mohammadsayedahmad92.atlassian.net/browse/RB-61), [PR #25](https://github.com/mo726/techtalks-routebook/pull/25) | `src/app/api/driver/sales/route.test.ts`; `tests/integration/sales-stock.integration.test.ts` | The main `integration` job linked above passed with these tests on commit `984032b`. |
| T-14: recover a committed payment after a lost response | [RB-65](https://mohammadsayedahmad92.atlassian.net/browse/RB-65), [PR #26](https://github.com/mo726/techtalks-routebook/pull/26) | `tests/integration/payment-recovery.integration.test.ts` | The main `integration` job linked above passed with this test on commit `984032b`. |
| T-15: opening debt, invoice and two payments | [RB-63](https://mohammadsayedahmad92.atlassian.net/browse/RB-63), [PR #22](https://github.com/mo726/techtalks-routebook/pull/22), strengthened in [PR #25](https://github.com/mo726/techtalks-routebook/pull/25) | `tests/integration/customer-account.integration.test.ts` | The main `integration` job linked above passed with this test on commit `984032b`. |
| T-11: preserve payment and flag excess after correction | [RB-64](https://mohammadsayedahmad92.atlassian.net/browse/RB-64), [PR #21](https://github.com/mo726/techtalks-routebook/pull/21), extended in [PR #25](https://github.com/mo726/techtalks-routebook/pull/25) | `tests/integration/reconciliation.integration.test.ts` | The main `integration` job linked above passed with this test on commit `984032b`. |
| T-03: Cedar Market browser journey | [RB-62](https://mohammadsayedahmad92.atlassian.net/browse/RB-62), [PR #28](https://github.com/mo726/techtalks-routebook/pull/28) | `tests/e2e/t03-cedar-market.spec.ts` | The spec is merged. The CI workflow does not run Playwright. The full live journey has not been run against a clean disposable database; RB-69 records the active-driver and database-access blockers. |

## Live production checks

RB-69 production evidence is recorded in [PR #34](https://github.com/mo726/techtalks-routebook/pull/34) and the README. The supervisor and driver sign-in, `/api/me`, sign-out and post-sign-out checks passed. Guest access redirects to `/login`; `/login` and `/api/csrf` return 200; unauthenticated `/api/me` and `/api/van-days` return 401 with `private, no-store`. These checks do not establish that T-03 passed. Existing production drivers have active van days, so the full scenario remains pending a clean demo database.
