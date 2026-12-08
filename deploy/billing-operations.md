# Billing: idempotency, dunning, proration, tax, documents, controls

Seven gaps closed in one pass. Each section states the failure that existed
before, because that is the only thing that justifies the code.

Everything here is self-contained: no new npm dependency, no hosted service, no
paid tier. Budget is $0 and this had to work inside it.

---

## 1. Webhook idempotency, per delivery

**Before.** The only idempotency was `payment_transactions.paystack_reference`
being UNIQUE, and that covers exactly one event: `charge.success`. Every other
event — `subscription.disable`, `invoice.payment_failed`, `charge.dispute.*` —
has no reference at all, so each Paystack retry re-ran its write. Harmless while
every handler was `updateMany` to a constant. Fatal the moment a handler sends an
email or moves money, which dunning does.

**Now.** A `webhook_events` row is claimed before any side effect.

| Step | Behaviour |
| --- | --- |
| Claim | `insert (provider, dedupe_key)`; a unique violation means already handled |
| Duplicate | `200 OK` immediately — Paystack treats non-2xx as failed delivery |
| Handler throws | row marked `failed`, still `200` (Paystack retries for 72 h) |
| Retry of a `failed` row | taken over and retried, `attempts` incremented |
| Claim insert fails | processed anyway, unclaimed, and logged as `webhook_claim_failed` |

`dedupe_key` = event name + the most specific identifier in the payload:
dispute code → refund id → transaction reference → invoice id → subscription
code. Where an id would otherwise be ambiguous the event family decides it: a
**refund** prefers its own `data.id` over the nested `transaction.reference`, so
two partial refunds against one charge are two events rather than one. That bug
existed for about ten minutes and the test caught it.

`event_id` is stored too. Paystack's id is authoritative when present; the derived
key exists because older deliveries and hand-replayed payloads omit it.

**Retention.** A maintenance job every 6 h releases claims older than 10 minutes
that were never settled (a crash mid-handler — otherwise Paystack's retry finds
`claimed` and is skipped forever, losing the event) and prunes rows past 30 days,
which is well beyond the 72-hour retry window.

Files: `services/webhookEvents.js`, `controller/subscriptionController.js#webhook`,
migration `20261216000000_webhook_event_dedupe`, `model webhook_events`.

---

## 2. Dunning

**Before.** `invoice.payment_failed` wrote `past_due` and stopped. No email, no
retry, and the grace window expired silently. Merchants found out by hitting a
wall.

**Now.** Two stages, derived from days remaining rather than from a schedule
stored at failure time, so a deploy window cannot skip a rung:

| Days left in grace | Stage | What it says |
| --- | --- | --- |
| 3–2 | `reminder` | card declined, everything works for N more days |
| 1–0 | `final` | the date access becomes read-only, in the subject line |

Rules that exist for a reason:

- **One email per stage, ever.** A declining card fires `invoice.payment_failed`
  on every retry. Six identical emails about one dead card trains the merchant to
  ignore all of them.
- **The date is in the email.** "Your card failed" is ignorable. "Read-only on
  9 December" is not.
- **Escalate, then stop.** No daily drip. Someone who has decided to leave should
  be allowed to leave.
- **A failed send is not recorded as sent**, so the next hourly pass retries it.
- **`dryRun`** exists so the job can be pointed at production before it is trusted.

Stage history lives in `payment_transactions.metadata.dunning.stages_sent`, so
the ladder is auditable from the row rather than only in logs.

Files: `services/dunning.js`, scheduler job `billing-dunning` (hourly).

---

## 3. Proration

**Before.** Starter → Premium mid-cycle had no charge logic at all.

**Now.** `credit = unused fraction × old price`, `charge = remaining fraction ×
new price`, `due = max(charge − credit, 0)`. Integer minor units throughout; no
floating point touches money.

- Upgrading on day 3 of a 31-day month: **$9.03 today**, not $29.
- **Downgrades credit forward, they never refund to a card.** A refund is a
  deliberate act with a support conversation attached, not a side effect of
  clicking a smaller plan.
- **The renewal date does not move,** because the merchant is paying for the
  remainder of a period they are already inside. Resetting it silently extends the
  cycle on every upgrade.
- Direction comes from **plan tier**, not price: Starter annual ($180) costs more
  than Premium monthly ($29) while still being the smaller plan.

`GET /billing/plan-change/quote` returns the quote, the tax on it, and a sentence
for the dashboard. A quote is advisory — the charge is recomputed when taken.

Files: `services/proration.js`, `controller/billingController.js#getPlanChangeQuote`.

---

## 4. Tax / VAT

**Before.** Nothing. `billingRecords.js` had a hardcoded `tax: 0` and the invoice
line said so. For a Nigerian business selling to Nigerian merchants that is not a
feature gap, it is uncollected liability.

**Now.** Tax is computed on the tax-exclusive price from the workspace's
`organizations.country`, at checkout and on the invoice.

Rates ship as data, overridable with `TAX_RATES_JSON` without a deploy:
NG 7.5%, ZA 15%, KE 16%, GH 15%, GB 20%, IE 23%, DE 19%, FR 20%, NL 21%,
ES 21%, IT 22%, CA 5%, AU 10%, IN 18%.

**US gets 0%, deliberately.** State sales tax on software varies by state and by
registration status. Guessing is worse than not collecting, so the invoice states
that tax was not collected and why.

Honest limits, stated rather than hidden: this **does not** file returns, validate
VAT numbers, handle EU reverse-charge B2B, or replace an accountant. It stops
under-collecting; it is not a tax system.

**Historic invoices never sprout tax.** `metadata.tax_minor` is the record of what
was actually charged, so an invoice issued before this existed shows zero, which
is the truth about it.

Total always equals subtotal + tax — asserted across 8 amounts × 8 countries.

Files: `services/tax.js`, wired into `initialize`, `toInvoice`, and the quote.

---

## 5. Invoice PDFs and credit notes

**Before.** `billingController` returned JSON, and the dashboard's "Download PDF"
opened a print window — killed by popup blockers, and a screenshot of a web page
rather than a document.

**Now.** `GET /billing/invoices/:id/pdf` returns a real PDF. A refunded invoice
returns a **credit note** (`CN-<invoice>`) instead, which is what accounting
software expects against the original.

Written by hand against the PDF 1.4 spec, no library:

- base-14 Helvetica, so no font data is embedded and the file is ~3 KB;
- deterministic — same invoice, same bytes, so it is testable and cacheable;
- `(` `)` `\` escaped, or a company name with a parenthesis corrupts the stream;
- non-Latin-1 folded to `?` rather than emitted as invalid bytes;
- smart punctuation transliterated, so `Dec 1 – Jan 1` does not render as `?`.

Verified by parsing, not by eye: xref offsets point at their objects, stream
`/Length` matches, and `pypdf` extracts the text correctly.

Files: `services/invoiceDocument.js`, `controller/billingController.js#getInvoicePdf`,
`Frontend/Dashboard/src/lib/billing.ts#downloadInvoicePdf`.

---

## 6. Checkout controls and spend caps

**Before.** An IP limiter: five initializations per 15 minutes per address. That
does not see two browser tabs from one workspace, and a mobile network hands out a
new IP every few minutes.

**Now**, all counted from `payment_transactions` so there is no in-memory counter
that resets on deploy:

| Guard | Limit | Why |
| --- | --- | --- |
| Open checkout | 30 min TTL, resumed not duplicated | the actual duplicate-payment cause: three tabs, three sessions |
| Per workspace per hour | 5 | a human never needs more; a loop does |
| Per workspace per day | 12 | same |
| Charged per UTC day | $200 | a runaway client loop charging real money |
| Attempts per UTC day | 20 | a loop that never completes still gets stopped |

A live checkout is answered `409 CHECKOUT_IN_PROGRESS` **with its reference**, so
the merchant finishes the session they already have. That single behaviour
prevents more duplicate charges than any limit.

Caps are env-overridable (`CHECKOUT_LIMIT_PER_HOUR`, `CHECKOUT_DAILY_CAP_MINOR`)
and a non-numeric value falls back to the default rather than to zero — a typo
must not take billing offline.

Files: `services/checkoutGuards.js`, `controller/subscriptionController.js#initialize`.

---

## 7. Scheduled reconciliation

**Before.** `/verify/:reference` existed for a merchant who came back and clicked.
Nobody covered a charge that succeeded while the tab was closed, a renewal into a
502, or a webhook delivered to a URL still deploying.

**Now.** A job every 30 minutes asks Paystack directly:

1. **Pending charges** → `GET /transaction/verify/:reference`. Settled only when
   Paystack says `success` **and** amount and currency match the row exactly. A
   mismatch is never auto-honoured — it is alerted and left for a human, because
   granting Premium for a $19 charge hides a pricing bug instead of fixing it.
2. **Paid periods that ended** with no renewal → logged, not cancelled.
   `resolveSubscriptionState` already makes an ended period read-only, and writing
   `expired` would erase the fact that this is a paying customer whose renewal is
   late.
3. **Disputes past their deadline** → `dispute_deadline_missed`, critical.

Guiding rule: **this job never invents a payment.** Every write is conditional on
the row still being `pending`, so two instances cannot both settle it.

Files: `services/reconciliation.js`, scheduler job `billing-reconciliation`.

---

## Scheduler jobs added

All follow the existing DB-locked pattern: `intSetting` interval,
`acquireLock`/`releaseLock`, timer in `startScheduler()`, `clearInterval` in
`stopScheduler()`.

| Job | Default | Env off-switch |
| --- | --- | --- |
| `billing-reconciliation` | 30 min | `BILLING_RECONCILIATION_ENABLED=false` |
| `billing-dunning` | 1 h | `BILLING_DUNNING_ENABLED=false` |
| `billing-webhook-maintenance` | 6 h | — |

---

## Deploy notes

- **Migration required.** `20261216000000_webhook_event_dedupe` creates
  `webhook_events`. The webhook works without it (the claim fails, the event is
  processed unclaimed, logged as `webhook_claim_failed`), but every event loses
  its idempotency until it is applied.
- **No new dependency.** Nothing to install.
- **Optional env:** `TAX_RATES_JSON`, `CHECKOUT_LIMIT_PER_HOUR`,
  `CHECKOUT_LIMIT_PER_DAY`, `CHECKOUT_DAILY_CAP_MINOR`, `CHECKOUT_DAILY_ATTEMPTS`.
- Good first run: `runReconciliationPass(prisma, { dryRun: true })` in a console
  before trusting it against production.

## Not done, on purpose

- **Filing returns / VAT-number validation / EU reverse charge** — needs a
  provider and an accountant.
- **Automatic refund execution to a card** — Paystack only refunds `processed`
  transactions and requires account balance; that stays a deliberate manual act.
- **Auto-cancelling a lapsed paid period** — see §7.2.
