# Sprint 4 Closeout Report

**Snapshot:** 2026-12-18 (Asia/Beirut; Jira status captured before RB-70 merged)
**Jira sprint:** RB Sprint 4, ID 39  
**Sprint goal:** Prove the Cedar Market browser journey, deploy the demo and close the quality evidence gaps.

## Status

Jira shows **9 of 12 stories Done** and **3 In Progress**. RB-68, RB-69 and RB-70 remain open. The release and sprint are not complete: the full live T-03 journey, backup/restore rehearsal and required reviews are still pending.

## Done stories and merged pull requests

| Jira story | Work | Merged PR evidence |
|---|---|---|
| [RB-59](https://mohammadsayedahmad92.atlassian.net/browse/RB-59) | Opening-balance form review and merge | [#24](https://github.com/mo726/techtalks-routebook/pull/24) |
| [RB-60](https://mohammadsayedahmad92.atlassian.net/browse/RB-60) | GitHub Actions CI | [#27](https://github.com/mo726/techtalks-routebook/pull/27) |
| [RB-61](https://mohammadsayedahmad92.atlassian.net/browse/RB-61) | T-02 and T-07 stock tests | [#25](https://github.com/mo726/techtalks-routebook/pull/25) |
| [RB-62](https://mohammadsayedahmad92.atlassian.net/browse/RB-62) | T-03 Cedar Market Playwright spec | [#28](https://github.com/mo726/techtalks-routebook/pull/28) |
| [RB-63](https://mohammadsayedahmad92.atlassian.net/browse/RB-63) | T-15 account acceptance test | [#22](https://github.com/mo726/techtalks-routebook/pull/22), [#25](https://github.com/mo726/techtalks-routebook/pull/25) |
| [RB-64](https://mohammadsayedahmad92.atlassian.net/browse/RB-64) | T-11 excess-payment acceptance test | [#21](https://github.com/mo726/techtalks-routebook/pull/21), [#25](https://github.com/mo726/techtalks-routebook/pull/25) |
| [RB-65](https://mohammadsayedahmad92.atlassian.net/browse/RB-65) | T-14 payment recovery test | [#26](https://github.com/mo726/techtalks-routebook/pull/26) |
| [RB-66](https://mohammadsayedahmad92.atlassian.net/browse/RB-66) | Driver screen review fix | [#32](https://github.com/mo726/techtalks-routebook/pull/32) |
| [RB-67](https://mohammadsayedahmad92.atlassian.net/browse/RB-67) | Supervisor screen review fixes | [#29](https://github.com/mo726/techtalks-routebook/pull/29), [#30](https://github.com/mo726/techtalks-routebook/pull/30), [#31](https://github.com/mo726/techtalks-routebook/pull/31) |

## In-progress stories and release state

| Jira story | Current state and remaining work |
|---|---|
| [RB-68](https://mohammadsayedahmad92.atlassian.net/browse/RB-68) | In Progress. Accessibility review, clean demo reset and script rehearsal are not recorded as complete on main; no merged PR was identified in the current GitHub history. |
| [RB-69](https://mohammadsayedahmad92.atlassian.net/browse/RB-69) | In Progress. [PR #33](https://github.com/mo726/techtalks-routebook/pull/33) fixes production PostgreSQL TLS; [PR #34](https://github.com/mo726/techtalks-routebook/pull/34) records live smoke results. Production is Ready and supervisor/driver authentication checks passed. Full T-03 needs a clean disposable Supabase project because all current drivers have active van days. Backup/restore into a separate database and the assigned settings review remain pending. |
| [RB-70](https://mohammadsayedahmad92.atlassian.net/browse/RB-70) | In Progress. This report and the PRD/TDD closeout draft record dated, explicitly unconfirmed assumptions. Distributor and whole-team review remain pending. |

The public demo is [techtalks-routebook-three.vercel.app](https://techtalks-routebook-three.vercel.app). Hosting is currently Vercel Hobby and Supabase Free. Vercel documents Hobby as personal/non-commercial use; Supabase Free has no automatic database backups and may pause after a week of low activity ([Vercel Hobby](https://vercel.com/docs/plans/hobby), [Supabase Free backup policy](https://supabase.com/kb/faqs/platform/free-plan-backups), [Supabase pause policy](https://supabase.com/kb/faqs/platform/free-project-pausing)). Plan eligibility and recovery limits need team confirmation before treating the demo as externally ready.

## Test and CI evidence

See [Sprint 4 test evidence](qa/sprint4-test-evidence.md) for test-file mappings, CI run links and the distinction between merged test code, passing integration jobs and the still-pending live T-03 run. On main commit `984032b`, the integration job passed and the unit/component job failed one van-day recovery test. RB-70 adds a wait for the opening controls to become enabled; the affected component test file passed locally (67 tests). Both pull-request checks and integration jobs passed; both jobs also passed on merge commit 3d4adb0.

## Product decisions

Distributor answers were not available in the Jira/Notion records reviewed for this report. The interim BR-10, cross-day payment, opening-debt, excess-payment, customer-history visibility and unit/currency/business-scope assumptions are listed in [PRD v1.1, Section 7](../RouteBook_PRD_v1.1.md#7-open-questions--assumptions) and [TDD v1.1, Section 10.3](../RouteBook_TDD_v1.1.md#103-product-decisions-and-assumptions). They are dated 2026-12-18 and explicitly unconfirmed. No person is recorded as agreeing to them.

## Closeout decision

RB-70 meets its Jira Definition of Done: the assumptions are dated and clearly unconfirmed, the PRD/TDD and honest checklist are merged to main with green CI, and this report is ready for team review. Whole-team review and distributor decisions remain pending; follow up on any feedback rather than treating this report as approval. Keep RB-68 and RB-69 open until their outstanding live checks and required reviews are complete.
