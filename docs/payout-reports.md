# Payout reports

A monthly report per store, available to every Revluma merchant on Shopify
Payments, that an accountant can accept as the record behind
the Shopify Payments deposits on the bank statement. It lists every payout
with its date, ID and amount, and the sales, refunds, adjustments and fees
behind each one. In the last month of the fiscal year it also lists the
sales that were paid out after the year closed.

Revluma reads the data from Shopify. The merchant exports nothing. Each
issued report downloads as **PDF**, **Word (.docx)** or **Excel (.xlsx)**.
All three are drawn from the same frozen report, so they carry identical
figures.

## Where the code lives

| Part | Path |
| --- | --- |
| Exact money (BigInt micro-units) | `Backend/src/services/payoutReports/money.js` |
| Months in the store time zone | `Backend/src/services/payoutReports/period.js` |
| Shopify GraphQL reads | `Backend/src/services/payoutReports/shopifyPayouts.js` |
| Proofs and report model (pure) | `Backend/src/services/payoutReports/builder.js` |
| Shared document model (sections, rows, cells) | `Backend/src/services/payoutReports/document.js` |
| PDF / Word / Excel rendering (EN/SV) | `pdf.js`, `docx.js`, `xlsx.js`, `labels.js` in the same folder |
| Issue, version, e-mail | `Backend/src/services/payoutReports/service.js` |
| Monthly delivery job | `Backend/src/services/payoutReports/delivery.js` (scheduler: `payout-report-delivery`, hourly) |
| API | `Backend/src/controller/payoutReportController.js`, `/api/v1/payout-reports` |
| Tables | `payout_report_profiles`, `payout_reports`, `payout_report_runs` (migration `20261221000000_payout_reports`) |
| Dashboard page | `Frontend/Dashboard/src/pages/PayoutReports.tsx` (`/dashboard/payout-reports`) |

## How accuracy is guaranteed

The builder issues a report only when every rule below holds. If one fails,
nothing is issued and the merchant sees the exact reason.

1. **No floats.** Amounts are parsed from Shopify's decimal strings into
   BigInt micro-units. A value that is not a plain decimal, or that has more
   than six decimals, is rejected rather than rounded.
2. **The month is over** in the store's own IANA time zone. A payout belongs
   to the month of its local issue date.
3. **Every payout is final.** If a payout is still scheduled or in transit,
   the report waits (`pending`). Failed and cancelled payouts are listed and
   excluded, because no money reached the bank.
4. **Every paid payout proves itself.**
   - Each transaction belongs to that payout, according to Shopify's own
     link (`associatedPayout`).
   - Each transaction is live, not test mode, and in the payout currency.
   - Each transaction's net equals its amount minus its fee.
   - No transaction appears in two payouts.
   - The transactions' nets add up exactly to the amount Shopify paid out,
     with no tolerance. A withdrawal adds up to the matching negative
     amount.
5. **Nothing is truncated.** Every Shopify list is paginated to the end. If
   a list is larger than the safety cap, the report is refused rather than
   cut short.
6. **Issued reports are immutable.** The reconciled content is frozen in
   `payout_reports.content` together with a SHA-256 fingerprint, which is
   also printed on every page. Re-checking a month with unchanged data
   returns the same version. If Shopify's data changed, a new version is
   issued (`MS-2026-11-v2`). The old version is marked superseded and is
   never edited.

Every attempt is written to `payout_report_runs` with its outcome and reasons.

## The document

- **Header on every page:** legal name, company registration number, VAT
  number, address, month and report number.
- **Footer on every page:** the source (Shopify Payments via the Admin API),
  when the data was retrieved, the store domain, the page number and the
  data fingerprint.
- **Page 1:**
  - a summary per currency;
  - a "Verified to the cent" statement;
  - a payouts table to match against the bank statement (date, payout ID,
    bank reference, sales, refunds, other, fees, net);
  - any excluded payouts;
  - the year-end section (fiscal year-end month only);
  - notes.
- **Detail pages:** the transactions in each payout, with a total row that
  equals the amount paid. When a table runs over a page, its header is
  repeated with "(continued)".
- **Language:** English or Swedish labels. The figures are identical in
  both; only the number format changes.

## Download formats

`GET /api/v1/payout-reports/stores/:storeId/reports/:reportId/:format`,
where `format` is `pdf`, `docx` or `xlsx` (anything else is a 404). The file
name is `Payout-report_<store>_<report number>.<ext>`.

- **PDF:** A4, fixed layout, for filing and sharing.
- **Word:** A4 with real Word structure: running header and footer with
  `Page X of Y` fields, tables whose header row repeats on every page, rows
  that never split across pages, right-aligned figures and document
  properties. Opens cleanly in Word, Pages, Google Docs and LibreOffice.
- **Excel:** sheets *Summary*, *Payouts*, *Transactions* (one row per
  transaction with its payout), *Year-end* and *Not paid* (when present).
  Amounts are numbers with a number format, dates are real dates, IDs stay
  text. Every table has a frozen, filterable header row and prints on A4
  with the company and page numbers in the margins. An amount is written as
  a number only when it reads back as exactly the same decimal; otherwise it
  is written as text. Totals are the report's own exact totals.

## Monthly e-mail

When a store switches the e-mail on, the job sends the previous month's
report from the 2nd of each month (UTC), with the PDF attached, to up to
five recipients.

- **Once per month:** each month is sent only once (`emailed_at`).
- **No backlog:** only months that end after the e-mail was switched on are
  sent.
- **Retries:** a month that is pending or blocked is retried every six
  hours. It is sent only once it proves itself.

Set `PAYOUT_REPORT_DELIVERY_ENABLED=false` to switch the job off.

## Requirements and limits

- **Scope:** the store must have granted `read_shopify_payments_payouts`.
  This scope is declared in `shopify-app/shopify.app.toml`. Stores installed
  before it was declared must reconnect.
- **Shopify Payments only:** PayPal, Klarna and other providers are not
  part of Shopify payouts.
- **Fee VAT:** the report states fees as Shopify charged them. Shopify's fee
  invoices stay in the Shopify admin (Finance > Payouts > Documents).
