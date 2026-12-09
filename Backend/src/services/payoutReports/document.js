'use strict';

// One format-neutral description of an issued payout report. The PDF, Word
// and Excel renderers all draw from this model, so the three files always
// carry the same sections, rows and figures. Nothing here computes money:
// every amount is an exact decimal string taken from the frozen report.
//
// Cell types:
//   { t: 'text',  v: string }
//   { t: 'date',  v: 'YYYY-MM-DD' }
//   { t: 'money', v: '-12.50', currency: 'SEK' }
//   { t: 'int',   v: 4 }
//   { t: 'empty' }

const { labels, monthName, typeLabel, statusLabel } = require('./labels');
const { parseMicros, toDecimalString } = require('./money');

const text = (v) => ({ t: 'text', v: v === null || v === undefined || v === '' ? '—' : String(v) });
const date = (v) => (v ? { t: 'date', v } : text(null));
const money = (v, currency) => (v === null || v === undefined ? text(null) : { t: 'money', v: String(v), currency });
const int = (v) => ({ t: 'int', v: Number(v) });
const empty = () => ({ t: 'empty' });

function grossOf(totals) {
  return toDecimalString(parseMicros(totals.charges) + parseMicros(totals.refunds) + parseMicros(totals.other), totals.currency);
}

function isoTimestamp(value) {
  const d = new Date(value);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

/**
 * report = { content, fingerprint, report_number, version, generated_at }
 */
function buildReportDocument(report) {
  const c = report.content;
  const lang = c.language === 'sv' ? 'sv' : 'en';
  const L = labels(lang);
  const company = c.company;
  const month = monthName(c.period, lang);
  const generated = isoTimestamp(report.generated_at);
  const address = (company.address_lines || []).filter(Boolean).concat(company.country ? [company.country] : []).join(', ');
  const idParts = [
    company.org_number ? `${L.orgNo} ${company.org_number}` : null,
    company.vat_number ? `${L.vatNo} ${company.vat_number}` : null,
  ].filter(Boolean);

  const doc = {
    lang,
    L,
    title: L.heading,
    fileTitle: `${L.documentTitle} ${report.report_number}`,
    identity: {
      legalName: company.legal_name,
      orgNumber: company.org_number || null,
      vatNumber: company.vat_number || null,
      idLine: idParts.join('     '),
      address,
      documentTitle: L.documentTitle,
      periodLabel: month,
      reportNo: report.report_number,
      reportNoLine: `${L.reportNo} ${report.report_number}`,
    },
    footer: {
      source: L.source(generated, c.store.domain),
      fingerprint: `${L.fingerprintLabel} ${report.fingerprint}`,
      versionNote: report.version > 1 ? L.supersedes(report.version) : null,
    },
    meta: [
      [L.companyLabel, company.legal_name],
      ...(company.org_number ? [[L.orgNo, company.org_number]] : []),
      ...(company.vat_number ? [[L.vatNo, company.vat_number]] : []),
      ...(address ? [[L.addressLabel, address]] : []),
      [L.reportNoLabel, report.report_number],
      [L.period, `${c.period_first_day} – ${c.period_last_day}`],
      [L.store, `${c.store.name} (${c.store.domain})`],
      [L.timeZone, c.time_zone],
      [L.generated, generated],
      [L.sourceLabel, L.sourceValue],
    ],
    summaries: c.totals.map((t) => ({
      currency: t.currency,
      rows: [
        { label: L.payoutsCount, cell: int(t.count) },
        { label: L.charges, cell: money(t.charges, t.currency) },
        { label: L.refunds, cell: money(t.refunds, t.currency) },
        { label: L.other, cell: money(t.other, t.currency) },
        { label: L.fees, cell: money(t.fees, t.currency) },
        { label: `${L.net} (${t.currency})`, cell: money(t.net, t.currency), total: true },
      ],
    })),
    verified: c.payouts.length > 0 ? { title: L.verifiedTitle, text: L.verified(c.payouts.length) } : null,
    noPayouts: c.payouts.length === 0 ? L.noPayouts : null,
    payouts: null,
    excluded: null,
    yearEnd: null,
    notes: { title: L.notesTitle, items: L.notes(c.time_zone) },
    details: null,
    transactions: null,
  };

  if (c.payouts.length > 0) {
    doc.payouts = {
      title: L.payoutsTitle,
      columns: [
        { label: L.colDate, weight: 60 },
        { label: L.colPayout, weight: 92 },
        { label: L.colCharges, weight: 72, align: 'right' },
        { label: L.colRefunds, weight: 66, align: 'right' },
        { label: L.colOther, weight: 60, align: 'right' },
        { label: L.colFees, weight: 66, align: 'right' },
        { label: L.colNet, weight: 95, align: 'right' },
      ],
      rows: c.payouts.map((p) => ({
        cells: [date(p.date), text(p.id), money(p.totals.charges, p.currency), money(p.totals.refunds, p.currency), money(p.totals.other, p.currency), money(p.totals.fees, p.currency), money(p.amount, p.currency)],
        note: p.bank_reference ? `${L.bankRef} ${p.bank_reference}` : null,
        bankReference: p.bank_reference || null,
        currency: p.currency,
      })),
      totals: c.totals.map((t) => ({
        label: `${L.total} ${t.currency}`,
        span: 2,
        cells: [text(`${L.total} ${t.currency}`), empty(), money(t.charges, t.currency), money(t.refunds, t.currency), money(t.other, t.currency), money(t.fees, t.currency), money(t.net, t.currency)],
      })),
    };

    doc.details = {
      title: L.detailTitle,
      columns: [
        { label: L.colDate, weight: 64 },
        { label: L.colType, weight: 110 },
        { label: L.colOrder, weight: 87 },
        { label: L.colAmount, weight: 86, align: 'right' },
        { label: L.colFee, weight: 76, align: 'right' },
        { label: L.colNetShort, weight: 88, align: 'right' },
      ],
      payouts: c.payouts.map((p) => ({
        id: p.id,
        headingParts: { id: p.id, date: p.date, amount: p.amount, currency: p.currency },
        continued: L.continued,
        rows: p.transactions.map((tx) => ({
          cells: [date(tx.date), text(typeLabel(tx.type, lang)), text(tx.order || tx.adjustment_reason || null), money(tx.amount, p.currency), money(tx.fee, p.currency), money(tx.net, p.currency)],
        })),
        total: {
          span: 3,
          cells: [text(`✓ ${L.detailTotal(p.transactions.length)}`), empty(), empty(), money(grossOf(p.totals), p.currency), money(p.totals.fees, p.currency), money(p.totals.net, p.currency)],
        },
      })),
    };

    // Flat list for spreadsheets: one row per transaction with its payout.
    doc.transactions = {
      columns: [
        { label: L.colPayout, weight: 18 },
        { label: L.colPayoutDate, weight: 14 },
        { label: L.colTransactionDate, weight: 16 },
        { label: L.colType, weight: 22 },
        { label: L.colOrder, weight: 14 },
        { label: L.colAmount, weight: 14, align: 'right' },
        { label: L.colFee, weight: 12, align: 'right' },
        { label: L.colNetShort, weight: 14, align: 'right' },
        { label: L.colCurrency, weight: 10 },
        { label: L.colTransactionId, weight: 20 },
      ],
      totals: c.totals.map((t) => ({
        span: 5,
        cells: [text(`${L.total} ${t.currency}`), empty(), empty(), empty(), empty(), money(grossOf(t), t.currency), money(t.fees, t.currency), money(t.net, t.currency), text(t.currency), empty()],
      })),
      rows: c.payouts.flatMap((p) => p.transactions.map((tx) => ({
        cells: [text(p.id), date(p.date), date(tx.date), text(typeLabel(tx.type, lang)), text(tx.order || tx.adjustment_reason || null), money(tx.amount, p.currency), money(tx.fee, p.currency), money(tx.net, p.currency), text(p.currency), text(tx.id)],
      }))),
    };
  }

  if (c.excluded_payouts.length > 0) {
    doc.excluded = {
      title: L.excludedTitle,
      note: L.excludedNote,
      columns: [
        { label: L.colDate, weight: 80 },
        { label: L.colPayout, weight: 140 },
        { label: L.colStatus, weight: 120 },
        { label: L.colAmount, weight: 171, align: 'right' },
      ],
      rows: c.excluded_payouts.map((p) => ({
        cells: [date(p.date), text(p.id), text(statusLabel(p.status, lang)), p.amount === null ? text(null) : money(p.amount, p.currency)],
      })),
    };
  }

  if (c.year_end) {
    const ye = c.year_end;
    doc.yearEnd = {
      title: L.yearEndTitle(month, c.period_last_day),
      note: L.yearEndNote,
      none: ye.transactions.length === 0 ? L.yearEndNone : null,
      columns: [
        { label: L.colDate, weight: 56 },
        { label: L.colType, weight: 70 },
        { label: L.colOrder, weight: 52 },
        { label: L.colAmount, weight: 66, align: 'right' },
        { label: L.colFee, weight: 54, align: 'right' },
        { label: L.colNetShort, weight: 66, align: 'right' },
        { label: L.colPaidOut, weight: 147 },
      ],
      rows: ye.transactions.map((tx) => ({
        cells: [date(tx.date), text(typeLabel(tx.type, lang)), text(tx.order), money(tx.amount, tx.currency), money(tx.fee, tx.currency), money(tx.net, tx.currency),
          text(tx.payout_id && tx.payout_date ? `${tx.payout_date} · ${tx.payout_id}` : tx.payout_id ? `${statusLabel(tx.payout_status, lang)} · ${tx.payout_id}` : L.notYetPaid)],
      })),
      totals: ye.totals.map((t) => ({
        span: 3,
        cells: [text(`${L.total} ${t.currency} (${t.count})`), empty(), empty(), money(grossOf(t), t.currency), money(t.fees, t.currency), money(t.net, t.currency), empty()],
      })),
    };
  }

  return doc;
}

module.exports = { buildReportDocument, grossOf };
