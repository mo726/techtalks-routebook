# Sprint 4 unsaved-form protection — RB-67 / P-40 PR 2

**Scope** RB-67 / P-40 unsaved-form fixes on `fix/nour-komayha-rb67-unsaved-forms` · **Status** Automated checks passed; manual checks are user-reported.

This note records the five form fixes and shared-guard fixes for mobile navigation and focus restoration. It distinguishes automated verification from user-reported manual testing. Codex did not perform manual browser testing for this record.

## Fix coverage

| Fix | Form or shared behavior | QA scope |
| --- | --- | --- |
| P40-02 | Van-load changes | Unsaved van-load edits are guarded during supported navigation; continuing preserves the draft, while confirmed discard allows navigation. Pending operations remain protected. |
| P40-03 | Customer creation | Raw form edits, including invalid or incomplete values, are protected. Navigation and sign-out use the shared guard; submission and retry preserve operation payload and idempotency behavior. |
| P40-04 | Product creation | Raw product edits are protected while existing exact-cent price parsing, validation limits, and canonical `priceCents` submission remain in place. |
| P40-05 | Opening balance | Edit and review stages are protected. Existing amount parsing, source and verification requirements, review confirmation, and operation retry behavior remain in place. |
| P40-06 | Invoice correction | Unsaved correction edits are guarded. Existing financial and stock rules, review and confirmation, and exact-payload retry behavior are retained. Invoice recovery is tab-scoped. |
| P40-06 follow-up | Late responses and stale invoice versions | Late responses cannot clear a newer invoice draft. A stale-version response requires refreshing the invoice and reviewing the newer version before another correction can proceed. |
| Shared guard | Mobile sidebar after guarded navigation | The sidebar remains open when the user continues editing. Confirmed discard closes it and permits the deferred navigation once; blocked navigation does not run its deferred callback. |
| Shared guard | Focus after automatic dialog closure | Focus returns to a still-usable trigger, or falls back to main content when the trigger is unavailable. Automatic closure does not perform the previously blocked navigation. |

## Automated verification

| Check | Result |
| --- | --- |
| Unit and component suite | 890 tests passed across 69 files |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |

These are the recorded automated results for the branch. They do not establish that the complete seeded end-to-end journey has been run.

## Manual checks reported by the user

The user reports manually testing all five forms (van load, customer creation, product creation, opening balance, and invoice correction), unsaved-changes warnings, mobile navigation, a 360px layout, keyboard navigation, and 200% zoom. These are user-reported checks; this document does not present them as browser testing performed by Codex.

## Accepted limitations and outstanding QA

- Browser Back/Forward interception is not included.
- Persistent recovery of unresolved operations across a page reload is not included. Invoice correction recovery is scoped to the current browser tab.
- The optional pre-submission stock preview for invoice correction is not included.
- The full seeded end-to-end journey remains unverified because a safe, authorized QA environment has not been established. No seed or database access was performed for this QA record.

