# 133: Invoice audit runs itself up to the send (2026-12-22)

Chris's contract:

> This needs to run weekly and publish a vendor credit memo request that compounds until HITL verifies and marks Credit Memo Request Sent, which moves it to the audit queue waiting for CM exact matching.

> Auto matching with alerts to HITL at 48 hours no CM, 7 Days no CM, and a critical alert at 14 days no CM. [On the 14-day hold:] Alert should propose it to our HITL.

```
Tue 4:40 AM CST        person            every 15 min          daily 6 AM CT
weekly run  ------->  verify + send ---> exact match  ------>  48 h / 7 d / 14 d alert
adds to the open      "Mark sent"        settles the request   14 d proposes a hold;
vendor request                                                 a person confirms it
```

Built in migration 355. It amends docs/81 decisions 1, 3 and 6.

## Weekly run: `credit_memo_weekly_run()`

`v_credit_memo_weekly_lines` gives every undecided line on a real invoice one verdict, and the run acts on it.

| Verdict | Action |
|---|---|
| Billed at or under agreement | Passed |
| Goods returned at the billed price, or price already corrected | Passed; nothing left to claim |
| Billed over agreement, with an office and an agreement to cite | Disputed, and added to the vendor's approved request |
| Unit mismatch, no agreement price, unknown office, no citation, negative quantity | No decision; listed in `credit_memo_weekly_runs.exceptions` |
| Request already sent, or taken out by a person | No decision; listed |

- The vendor request is every `approved`, unsent row for that vendor, so it grows each week and starts over after "Mark sent".
- Un-approving an invoice records `unapproved_by` on the request. The run leaves it alone until a person approves it again.
- A partial return reduces the claimed quantity and amount in proportion. The 15-minute price sync applies the same rule. Only returns that name the invoice count.
- Credit documents are never claimed (docs/81, CONVENTIONS 10b).

## Matching: `credit_memo_reconcile()`

The old version compared the tax-inclusive memo total with the pre-tax request, so an exact match was almost impossible, and it linked other credits to the closest request by amount. Now a request is settled only when one of these is exact:

1. `invoice_total`: the memo names the invoice and its pre-tax amount equals the request.
2. `invoice_lines`: every claimed line is settled to the cent by price corrections, or by returns at the billed price.
3. `amount_items`: the memo names no invoice, but exactly one sent request and one memo share the amount, and every memo item is a claimed item.

A credit that touches a claimed line for a different amount waits for a person. Every other credit is recorded and closed. A person's earlier review is never rewritten. Claimed lines settle whenever a request is received, whoever closed it.

## Alerts and holds

`credit_memo_alerts_raise()` counts from `sent_at` and raises one alert per request at the highest stage reached. `scripts/credit-memo-alerts.mjs` posts one message per vendor and stage, and marks it delivered only after the post succeeds. It also announces the weekly request.

The 14-day alert adds a `proposed` row to `invoice_payment_holds`. `POST /api/credit-memos/hold` (people only) confirms, declines or releases it. A confirmed hold removes the invoice from the Tuesday QuickBooks file. It cannot stop an invoice that already went out for payment, and the alert says so. When the credit arrives the hold is released. There is no button for this yet: a screen change needs a signed-off mockup first (CONVENTIONS 11c).

## Simulation on live data (2026-12-22, read-only)

| | ABC | SRS |
|---|---:|---:|
| Lines claimed | 96 on 36 invoices, $19,545.78 | 17 on 5 invoices, $1,207.25 |
| Lines passed | 573 | 169 |
| Left as exceptions | 21 | 0 |

$18,718.43 of the ABC claims are the Pensacola agreement. Matching settles 3 requests on the first run and clears the 45 credits waiting for review: none of the rest touches a claimed line.

## Known limits

- A return that carries only a PO number, not the invoice number, is not netted out. One such case today is worth $21.20.
- Requests are paired with a memo only through the vendor's own reference or rule 3.

## Tests

`scripts/tests/invoice-audit-weekly.sh` (needs a disposable Postgres) and `scripts/tests/credit-memo-alerts.test.mjs`.

## Rollback

`select cron.unschedule('credit-memo-weekly-run')` stops the weekly run. Re-run migration 289 section 2, then 343, to restore the old matching. The previous `credit_memo_claims_sync` is the current body without the `returned_share` and `quantity > 0` terms. Decisions the run made are ledger rows signed "Weekly credit memo run"; reverse one by adding a newer row, never by deleting.
