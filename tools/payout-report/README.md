# Payout report (done-for-you service)

Turns a merchant's Shopify Payments transactions export into a PDF payout
report with **their** company name, company registration number and VAT
number in the header of every page. Built for merchants whose accountant
wants payout reports that carry the company's details.

Everything runs locally. Merchant files stay in `clients/` and finished
reports in `out/`. Both folders are git-ignored, so real data never goes in
the repo.

## One-time setup

```bash
pip install -r tools/payout-report/requirements.txt   # add --break-system-packages if pip refuses
```

## Per merchant

1. Ask the merchant for:
   - legal company name, org.nr / company reg. no., VAT no., address
   - optional: their own logo (PNG). **Never use Shopify's logo.**
2. Copy `sample/company.json` to `clients/<store>/company.json` and fill it in.
3. The merchant exports the data and emails you the CSV:
   Shopify admin > **Finance > Payouts > View transactions > Export >
   Items by date** (CSV). You never need their password.

## Make a report

```bash
cd tools/payout-report
python3 payout_report.py \
  --company clients/<store>/company.json \
  --transactions clients/<store>/<export>.csv \
  --from 2026-11-23 --to 2026-11-29 \
  --lang sv \
  --out out/<store>-2026-11-23_2026-11-29.pdf
```

- `--lang sv` for Swedish labels, `en` for English.
- `--from`/`--to` filter by **payout date**, so the report matches the
  bank statement.
- `--include-pending` adds transactions that are not in a payout yet
  (normally leave this off).
- `--no-detail` skips the transaction list pages.

## Files re-saved in Excel

Ask the merchant to send the export **exactly as Shopify downloads it**.
Opening it in Excel and saving it (common on Swedish computers) changes it:

- the separator becomes `;` (the tool reads this fine), and
- the 12-digit payout IDs become `1,67381E+11`. The digits are lost, so the
  payouts can no longer be matched in Shopify or on the bank statement.

The tool refuses to make a report from damaged IDs. `--draft` makes a review
copy with DRAFT on every page, for checking the numbers only.

## Cover whole payouts

A payout holds sales from up to about two weeks before its date. For a
monthly report by payout date, ask for an export that starts at least two
weeks before the month's **first** payout date. Look up that date first: with
weekly Monday payouts, November 2026's first payout was 2 Nov, so the export
must start by 19 Oct (ask for 15 Oct to 30 Nov).

If the export starts too late or ends too early for a payout, that payout is
**left out of the totals** rather than shown with a figure that would not match
the bank. The report says so in an amber "Not included in this report" box with
the payout's date and ID, and the checks list it as "Note". Every figure that
is on the report is then complete. To include it, get an export that covers it
and run the report again.

## What the accountant gets

In Sweden each Shopify payout is booked as its own entry (bank, card fees,
settlement account), with the payout report as the supporting document. So:

- **One block per payout** in the transaction pages, ending in a payout total
  equal to the bank deposit, with payment method (card brand, Klarna, Swish)
  and the amount the customer paid when it was in another currency.
- **Paid out after this period** (only with `--year-end`): transactions dated
  in the period that Shopify paid out after it, i.e. the balance still at
  Shopify on the closing date. Not in the totals; only rows dated in the
  period are counted. Use it for the fiscal year-end report (December for a
  calendar year). Monthly reports leave it out so each one matches the bank
  statement's deposits for the month and nothing else.
- **VAT on fees** is labelled as such, with a note: it is the VAT Shopify
  charged on its own fees, not VAT on sales.

## Before you send it

- Read the **Reconciliation checks** box. Anything marked "Check" (or a
  `warning:` printed in the terminal) needs a look first.
- Open Shopify admin with the merchant's numbers, or ask them for one bank
  statement line, and spot-check one payout ID and amount.
- Mixed currencies: run one report per currency.

## What the report says about its source

It never claims to be issued by Shopify. The footer box names the export
file, prints its SHA-256 fingerprint, says who prepared it, and tells the
accountant where to verify each payout (Shopify admin > Finance > Payouts,
and the bank statement).

## Tests

```bash
python3 -m pytest tools/payout-report -q
```

## Invoicing the merchant

`invoice.py` makes a one-page PDF invoice in the same style. Seller details
(including the bank account) go in `clients/seller.json` and each invoice in
`clients/<store>/invoice_<number>.json`. Both stay in the git-ignored
`clients/` folder, so bank details never reach the repo. See the docstring at
the top of `invoice.py` for the JSON fields. The script refuses to run if the
IBAN checksum fails.

```bash
python3 invoice.py --seller clients/seller.json \
  --invoice clients/<store>/invoice_RV-2026-001.json \
  --out out/Revluma_Invoice_RV-2026-001.pdf
```

No VAT is charged (supplier outside the EU, not VAT registered); the invoice
carries a reverse-charge note so an EU business customer accounts for it.
