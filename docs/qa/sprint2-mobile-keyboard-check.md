# Sprint 2: mobile (360px) and keyboard check

**Date:** 3 Dec 2026 · **Checked by:** Jad Issa · **Branch:** `feat/jad-mobile-keyboard-qa`
(the login/sign-out fixes are on `feat/jad-login-sign-out`)

## What was checked

Every Sprint 2 screen, as required by the TDD testing section ("keyboard
navigation, visible focus, labelled controls, clear pending/error states, and
forms at 360-pixel mobile and desktop widths"):

- **Widths:** 360 × 740 (small Android phone) and 1280 × 800 (desktop).
- **Mobile:** no sideways scrolling of the page, nothing cut off, readable
  text, tap targets at least 24 × 24 px.
- **Keyboard only:** Tab / Shift+Tab / Enter / Space / Escape. Every control
  reachable in a sensible order, a visible focus outline on every control,
  forms submittable with Enter, focus never lost.
- **Automated:** axe-core 4 (WCAG 2.0/2.1/2.2 A + AA and best-practice rules)
  on each screen at both widths.

The screens ran in Chrome with realistic sample data, including very long shop
and product names to stress small screens.

## Results

| Screen | 360px before | Keyboard before | After fixes |
| --- | --- | --- | --- |
| Login `/login` | Pass | Focus lost after a failed sign-in | Pass |
| Overview `/` (both roles) | Pass | Pass | Pass |
| Customers `/supervisor/customers` | Table cut off, needs sideways scroll | Table not scrollable by keyboard; focus lost after "Load more" | Pass |
| New customer `/supervisor/customers/new` | Back link too small to tap | Focus lost after a failed save | Pass |
| Products `/supervisor/products` | Status/Added columns cut off | Same as Customers | Pass |
| New product `/supervisor/products/new` | Back link too small to tap | Focus lost after a failed save | Pass |
| Van days `/supervisor/van-days` | Low-contrast text on selected day card | Pass | Pass |
| Assigned visits `/driver/visits` | Header showed "VAN-07 Â· 2026-12-03" | Pass | Pass |
| Van stock `/driver/stock` | Pass | Table not scrollable by keyboard | Pass |
| Invoice `/driver/invoices/[id]` | Line-total column only visible by scrolling | Table not scrollable by keyboard; two `<main>` landmarks | Pass |
| Navigation menu (all screens) | Pass | Escape did not close the mobile menu; "Skip to content" did not move focus | Pass |

After the fixes, axe-core reports **0 violations on every screen at both widths**.

## Issues found and fixed

1. **Customer and product lists were cramped at 360px.** The table squeezed
   names into narrow columns and pushed Status/Added off screen. Phones now get
   one card per record; tablets and desktops keep the table.
2. **Wide tables could not be scrolled with the keyboard** (invoice items, van
   stock). The shared `Table` scroll area is now focusable (Tab, then arrow
   keys) and named after the table caption.
3. **Keyboard focus was lost** after "Load more", a failed save on the create
   forms, a failed sign-in, or a failed sign-out, because the button is
   disabled while it works. Focus now returns to a sensible place: the button,
   the first invalid field, or the cleared password field.
4. **The mobile menu could not be closed with Escape.** Escape now closes it
   and returns focus to the menu button.
5. **"Skip to content" did not move focus** into the page. `<main>` is now the
   focus target.
6. **Text encoding bug on Assigned visits:** the header showed "Â·" instead of
   "·".
7. **Invoice page had a `<main>` inside the shell's `<main>`.** Screen readers
   announce two main areas; changed to a `<div>`.
8. **Low contrast:** grey summary text on the selected van-day card was 4.37:1;
   raised to meet the 4.5:1 minimum.
9. **Small tap targets:** the "← Customers" and "← Products" back links were
   20px tall, now 36px. The "Show password" option has a larger tap area.

## Not covered

- Real phones (only Chrome's mobile emulation), and screen readers (NVDA or
  VoiceOver).
- A live Supabase/Postgres backend: API responses were simulated with sample
  data matching the API contracts.

## How to repeat the check by hand

1. Run `npm run dev` and sign in.
2. In Chrome, press F12, then Ctrl+Shift+M, and set the width to 360.
3. On each screen above, check that nothing is cut off. Then put the mouse away
   and use Tab, Shift+Tab, Enter and Escape to complete every action on the
   page.
