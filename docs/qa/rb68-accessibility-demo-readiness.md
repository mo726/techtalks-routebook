# RB-68 accessibility and demo readiness

**Date:** 19 Dec 2026
**Scope:** local RB-68 working tree and comparison with deployed Production
**Purpose:** record verified evidence and remaining live-demo checks; this is
not an accessibility conformance certification.

## Accessibility review

The existing [Sprint 2 mobile and keyboard check](./sprint2-mobile-keyboard-check.md)
records the earlier 360px and keyboard pass for login, both role overviews,
customers, products, their creation forms, van days, driver visits, driver
stock, driver invoice, and shared navigation.

This RB-68 pass reviewed the additional opening-balance and customer-account
flows, current shared-shell palette, and existing automated UI coverage. The
coral design token was darkened for text and control backgrounds after contrast
calculation found that the prior `#e15546` coral gave white text a 3.76:1 ratio
and coral text on `#fcece7` a 3.27:1 ratio. The replacement `#bd3b2e` gives
white text 5.48:1 and text on `#fcece7` 4.78:1; both meet WCAG AA for normal
text. The deeper hover color `#a93429` gives white text 6.54:1. The brighter
coral remains available for decorative use only.

| Screen / flow | Automated evidence | Manual 360px, 200% zoom, keyboard, screen reader, and Lighthouse |
|---|---|---|
| Sign-in `/login` | Sign-in form tests cover labels, errors, focus recovery, and authentication request behavior. The session-check tests confirm sign-in stays available while `/api/me` is pending and that the probe is aborted after five seconds. | Local Chromium check at 360px and 640px (the latter is a reflow proxy for a 200% 1280px viewport, not an actual browser zoom session): no horizontal page overflow. Axe-core found 23 passing rules, zero violations and zero incomplete checks on `/login`. Tab moves from Email to Password with a visible 2px focus ring and coral border. After PR #37 deployed, production `/login` passed axe with 23 rules and zero violations; the signed-out notice passed with 32 rules and zero violations. A production session-expired check then found that a pending `/api/me` request could leave the submit button disabled for more than 15 seconds, causing a serious contrast violation. PR #38 keeps the button enabled, announces the check as a status, and aborts the request after five seconds. After PR #38 deployed, a 360px production check held `/api/me` for 10 seconds in the browser; the request was aborted after five seconds, the button remained enabled, the status cleared, and axe reported 32 passing rules and zero violations. Other pages and screen-reader checks remain pending. |
| Shared shell and both role overviews `/` | Navigation tests cover role-limited links, current-page state, mobile menu, Escape, and unsaved-change protection. | Not completed in this pass. |
| Supervisor customers, products, create forms, van days, reconciliation, and invoices | Existing component tests cover form validation, operation states, announcements, and navigation guards. | Not completed in this pass. |
| Driver visits, stock, and invoices | Existing component tests cover workflows, loading/error states, and route behavior. | Not completed in this pass. |
| Customer account and opening-balance verification | Tests cover account totals/history/provenance, eligible entry point, amount/source/verified validation, locked responses, retry behavior, and field errors. | Not completed in this pass. |

Lighthouse has not been run for RB-68. Axe-core has only been run on /login in
the local Chromium session; authenticated screen audits and per-page manual
inspections are not claimed here. The prior Sprint 2 report does not include
the current account, opening-balance, reconciliation, invoice, or redesigned
shell states at 200% zoom.

Before calling the accessibility portion complete, use the seeded disposable
DEMO project and record results for every screen above at 360px and 200% zoom.
Exercise all controls with keyboard only and run Lighthouse accessibility (or
axe) on each representative state. Check that non-color text/status announces
surplus, shortage, and excess; labels and error descriptions are associated;
focus remains visible; and no page-level horizontal scrolling is introduced.

## Demo database readiness

The seed is additive and is not a destructive reset. The seed now requires a
demo confirmation, checks that the Supabase API URL and PostgreSQL host match
the declared project ref, refuses `NODE_ENV=production`, requires a private
staff password, and never prints that password.

The app's `.env.local` and a demo database connection were not available as a
verified disposable target for this pass. On 19 Dec, the seed was invoked
with placeholder values and an intentionally incorrect confirmation. It
refused before network access; no database was contacted or changed. Follow
the exact fresh-project and migration steps in the README, then verify the
seed output shows the intended demo project ref and the expected `PREPARING` baseline.

## Automated quality checks

On 19 Dec 2026, the follow-up branch passed `npm run lint`,
`npm run typecheck`, and `npm test` (72 test files, 1,044 tests). The
sign-in form tests also passed independently (10 tests). These checks do not
include the gated Playwright T-03 flow or a live demo rehearsal.

## Demo script and rehearsal

[The five-minute demo script](../demo-script.md) covers the planned supervisor
setup, driver sale/payment, supervisor correction, stock/cash reconciliation,
and customer account history. Expected values are documented at each step.

The script has not been rehearsed end-to-end against the demo database. Record
the rehearsal date and any deviations here after completing that run.
