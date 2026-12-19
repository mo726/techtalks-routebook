# RouteBook five-minute demo

## Before the demo

- Use only the disposable DEMO project and seeded `Cedar Market`, `Bottle`
  ($1.00), supervisor, driver, and `PREPARING` van day.
- Start the app with `npm run dev`. Sign-in emails are
  `seed.supervisor@example.com` and `seed.driver@example.com`; use the private
  `SEED_STAFF_PASSWORD` value. Do not put passwords in slides, recordings, or
  this document.
- Start with a `PREPARING` van day and no prior sale, payment, correction, or
  closing. The seed is additive; see the repeatable reset steps in the README.

## Walkthrough

| Time | Who / page | Action | Say |
|---|---|---|---|
| 0:00–0:45 | Supervisor · `/supervisor/van-days` | Select the prepared van day, assign Cedar Market as a visit, set Bottle opening quantity to 100, save the load, review, and open the day. | “The supervisor prepares a route and records the exact stock leaving the depot.” |
| 0:45–1:45 | Driver · `/driver/visits` | Sign in as the driver. At Cedar Market, create a sale of 20 Bottles and confirm it. Record a $15.00 payment against the invoice. | “The driver accidentally records 20 Bottles. The sale is $20, and the customer pays $15, leaving $5 outstanding.” |
| 1:45–2:15 | Driver · `/driver/stock` | Show Bottle stock at 80. Open the invoice from the visit. | “Stock follows the recorded sale: 100 loaded minus 20 sold leaves 80.” |
| 2:15–3:15 | Supervisor · `/supervisor/invoices/{id}` | Sign in as supervisor, open the invoice, change Bottle quantity from 20 to 15, enter reason `Only 15 bottles were delivered`, and submit the correction. | “The supervisor corrects the mistake with a reason. The invoice is now $15, matching the $15 payment.” |
| 3:15–4:00 | Driver · `/driver/stock` and `/driver/visits` | Refresh stock and return to the visit. Show 85 Bottles and the corrected invoice/customer balance. | “The correction returns five Bottles to available stock. The customer now owes $0.” |
| 4:00–4:40 | Supervisor · `/supervisor/van-days` → Close this day | Enter counted Bottle quantity 85 and counted cash $15. Review and confirm the close. | “The physical count and cash match the expected values, so both differences are zero.” |
| 4:40–5:00 | Supervisor · `/customers/{id}/account` | Show Cedar Market’s account summary and invoice/payment history. | “The account keeps the sale and payment history alongside the current balance.” |

## Expected checkpoints

- Opening load: 100 Bottles.
- First recorded sale: 20 Bottles / $20.00; payment: $15.00; initial due: $5.00.
- Corrected sale: 15 Bottles / $15.00; payment remains $15.00; due: $0.00.
- Corrected available stock: 85 Bottles.
- Closing count: 85 Bottles and $15.00 cash; both reconciliation differences: $0.
- Customer account: one corrected invoice and its $15.00 payment.

If a value differs, stop and do not continue the demo on a data-bearing database.
Use the fresh-demo reset procedure in the README before rehearsing again.
