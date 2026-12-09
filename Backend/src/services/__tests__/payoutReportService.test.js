'use strict';

// Payout reports: issuing immutable versions, the PDF, monthly delivery,
// the company profile and e-mail attachments.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// No network and no token handling in unit tests.
const graphqlPath = path.join(__dirname, '..', 'shopifyGraphql.js');
require.cache[graphqlPath] = { id: graphqlPath, filename: graphqlPath, loaded: true, exports: { shopifyGraphql: async () => { throw new Error('unexpected network call'); } } };

const PDFDocument = require('pdfkit');
const fetchers = require('../payoutReports/shopifyPayouts');
const { generatePayoutReport, emailReport, reportEmail, classifyFetchError } = require('../payoutReports/service');
const { renderPayoutReportPdf } = require('../payoutReports/pdf');
const { buildPayoutReport } = require('../payoutReports/builder');
const { runPayoutReportDeliveries, duePeriod } = require('../payoutReports/delivery');
const { normaliseProfileInput } = require('../payoutReports/profile');
const { sendMail } = require('../../utils/mailer');
const { novemberFixture, tx, SHOP, COMPANY } = require('./fixtures/payoutReportFixture');

const STORE = { id: '3ed79446-cb6d-4a1c-b174-9ec1ab91fe15', organization_id: 'a251e17b-94d9-4fc5-9349-bbecf9e90a9a', platform: 'shopify', status: 'active', shop_domain: SHOP.domain, granted_scopes: 'read_orders,read_shopify_payments_payouts' };

function fakeDb({ profile = { store_id: STORE.id, ...COMPANY, fiscal_year_end_month: 6 } } = {}) {
  const db = {
    profiles: profile ? [{ ...profile }] : [],
    reports: [],
    runs: [],
    payout_report_profiles: {
      findUnique: async ({ where }) => db.profiles.find((p) => p.store_id === where.store_id) || null,
      findMany: async () => db.profiles.filter((p) => p.auto_email).map((p) => ({ ...p, stores: STORE })),
      update: async ({ where, data }) => Object.assign(db.profiles.find((p) => p.store_id === where.store_id), data),
    },
    payout_reports: {
      findFirst: async ({ where }) => {
        const rows = db.reports.filter((r) => r.store_id === where.store_id && r.period === where.period
          && (!where.emailed_at || r.emailed_at)).sort((a, b) => b.version - a.version);
        return rows[0] || null;
      },
      create: async ({ data }) => { const row = { id: `rep-${db.reports.length + 1}`, emailed_at: null, ...data }; db.reports.push(row); return row; },
      updateMany: async ({ where, data }) => {
        for (const r of db.reports) if (r.store_id === where.store_id && r.period === where.period && r.status === where.status && r.id !== where.id.not) Object.assign(r, data);
      },
      update: async ({ where, data }) => Object.assign(db.reports.find((r) => r.id === where.id), data),
    },
    payout_report_runs: { create: async ({ data }) => { db.runs.push(data); return data; } },
    $transaction: async (fn) => fn(db),
  };
  return db;
}

function fakeFetch(payouts = novemberFixture(), { shop = SHOP, yearEnd = [] } = {}) {
  const calls = { payouts: 0, transactions: 0, yearEnd: 0 };
  return {
    calls,
    PayoutFetchError: fetchers.PayoutFetchError,
    missingScopes: fetchers.missingScopes,
    fetchShop: async () => shop,
    fetchPayoutsSince: async () => { calls.payouts += 1; return payouts.map((p) => p.payout); },
    fetchPayoutTransactions: async (_store, payout) => { calls.transactions += 1; return payouts.find((p) => p.payout.id === payout.id).transactions; },
    fetchTransactionsProcessedBetween: async () => { calls.yearEnd += 1; return yearEnd; },
  };
}

const NOW = new Date('2026-12-02T06:00:00Z');

// ── issuing ──────────────────────────────────────────────────────────────

test('a provable month is issued once; the same data again is unchanged', async () => {
  const db = fakeDb();
  const fetch = fakeFetch();
  const first = await generatePayoutReport(db, { store: STORE, period: '2026-11', now: NOW, fetch });
  assert.equal(first.status, 'ready', JSON.stringify(first.problems));
  assert.equal(first.report.report_number, 'MS-2026-11');
  assert.equal(first.report.version, 1);
  assert.equal(first.report.payout_count, 3);
  assert.equal(fetch.calls.transactions, 4); // every paid payout in the widened window
  const again = await generatePayoutReport(db, { store: STORE, period: '2026-11', now: NOW, fetch });
  assert.equal(again.status, 'unchanged');
  assert.equal(db.reports.length, 1);
  assert.deepEqual(db.runs.map((r) => r.status), ['ready', 'unchanged']);
});

test('changed Shopify data issues a new version and supersedes the old one', async () => {
  const db = fakeDb();
  await generatePayoutReport(db, { store: STORE, period: '2026-11', now: NOW, fetch: fakeFetch() });
  const changed = novemberFixture();
  changed[2].payout.status = 'FAILED';
  const second = await generatePayoutReport(db, { store: STORE, period: '2026-11', now: NOW, fetch: fakeFetch(changed) });
  assert.equal(second.status, 'ready');
  assert.equal(second.report.version, 2);
  assert.equal(second.report.report_number, 'MS-2026-11-v2');
  assert.deepEqual(db.reports.map((r) => r.status), ['superseded', 'ready']);
});

test('a report that does not reconcile is never stored', async () => {
  const db = fakeDb();
  const broken = novemberFixture();
  broken[1].transactions.pop();
  const result = await generatePayoutReport(db, { store: STORE, period: '2026-11', now: NOW, fetch: fakeFetch(broken) });
  assert.equal(result.status, 'blocked');
  assert.equal(db.reports.length, 0);
  assert.equal(db.runs[0].status, 'blocked');
  assert.equal(db.runs[0].problems[0].code, 'PAYOUT_DOES_NOT_RECONCILE');
});

test('without a profile, without payout access, or before month end, nothing is issued', async () => {
  await assert.rejects(generatePayoutReport(fakeDb({ profile: null }), { store: STORE, period: '2026-11', now: NOW, fetch: fakeFetch() }), { code: 'PAYOUT_REPORT_PROFILE_REQUIRED' });
  const noScope = await generatePayoutReport(fakeDb(), { store: { ...STORE, granted_scopes: 'read_orders' }, period: '2026-11', now: NOW, fetch: fakeFetch() });
  assert.equal(noScope.status, 'failed');
  assert.equal(noScope.problems[0].code, 'SHOPIFY_PAYOUTS_ACCESS_DENIED');
  const fetch = fakeFetch();
  const early = await generatePayoutReport(fakeDb(), { store: STORE, period: '2026-11', now: new Date('2026-11-30T12:00:00Z'), fetch });
  assert.equal(early.status, 'pending');
  assert.equal(fetch.calls.payouts, 0);
});

test('Shopify failures are reported as actionable reasons, never as a report', async () => {
  const fetch = fakeFetch();
  fetch.fetchPayoutsSince = async () => { throw Object.assign(new Error('x'), { code: 'SHOPIFY_GRAPHQL_ERROR', shopifyErrors: [{ message: 'Access denied for payouts field.', codes: ['ACCESS_DENIED'] }] }); };
  const db = fakeDb();
  const result = await generatePayoutReport(db, { store: STORE, period: '2026-11', now: NOW, fetch });
  assert.equal(result.status, 'failed');
  assert.equal(result.problems[0].code, 'SHOPIFY_PAYOUTS_ACCESS_DENIED');
  assert.equal(db.reports.length, 0);
  assert.equal(classifyFetchError(new fetchers.PayoutFetchError('SHOPIFY_PAYMENTS_NOT_ACTIVE', 'no')).code, 'SHOPIFY_PAYMENTS_NOT_ACTIVE');
  assert.equal(classifyFetchError(Object.assign(new Error('x'), { status: 503 })).code, 'SHOPIFY_UNAVAILABLE');
});

test('the year-end month fetches the cut-off transactions', async () => {
  const db = fakeDb({ profile: { store_id: STORE.id, ...COMPANY, fiscal_year_end_month: 11 } });
  const payouts = novemberFixture();
  const fetch = fakeFetch(payouts, { yearEnd: payouts[3].transactions });
  const result = await generatePayoutReport(db, { store: STORE, period: '2026-11', now: NOW, fetch });
  assert.equal(result.status, 'ready', JSON.stringify(result.problems));
  assert.equal(fetch.calls.yearEnd, 1);
  assert.equal(result.report.content.year_end.transactions.length, 1);
});

// ── PDF ──────────────────────────────────────────────────────────────────

async function pdfText(report) {
  const original = PDFDocument.prototype.text;
  const seen = [];
  PDFDocument.prototype.text = function patched(value, ...rest) { seen.push(String(value)); return original.call(this, value, ...rest); };
  try {
    const buffer = await renderPayoutReportPdf(report);
    return { buffer, text: seen.join('\n') };
  } finally {
    PDFDocument.prototype.text = original;
  }
}

function issued(lang = 'en', extra = {}) {
  const built = buildPayoutReport({ period: '2026-11', now: NOW, shop: SHOP, company: { ...COMPANY, report_language: lang, fiscal_year_end_month: 6 }, payouts: novemberFixture(), ...extra });
  return { content: built.content, fingerprint: built.fingerprint, report_number: 'MS-2026-11', version: 1, generated_at: '2026-12-02T06:00:00.000Z' };
}

test('the PDF carries the company identity, every payout and the exact totals', async () => {
  const { buffer, text } = await pdfText(issued('en'));
  assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
  for (const expected of ['Sveto AB', 'Reg. no. 556722-6534', 'VAT no. SE556722653401', 'Report no. MS-2026-11', 'November 2026',
    '164044505425', '164500000001', '164500000002', '730.45', '1,457.98', '951.79', '3,140.22', '3,488.00', '-82.78',
    'Verified to the cent', 'Bank ref. SHOPIFY-7X2K9', '#1003', 'Europe/Stockholm']) {
    assert.ok(text.includes(expected), `PDF is missing ${expected}`);
  }
  assert.ok(!text.includes('164500000003'), 'a December payout must not appear in November');
  // The company header is on every page.
  const pages = text.split('\n').filter((line) => line === 'Sveto AB').length;
  assert.ok(pages >= 2);
  assert.match(text, /Page 1 of \d/);
});

test('the Swedish PDF has the same figures in Swedish format', async () => {
  const { text } = await pdfText(issued('sv'));
  for (const expected of ['Utbetalningsrapport', 'Org.nr 556722-6534', 'Momsreg.nr SE556722653401', 'november 2026', '1\u00a0457,98', '3\u00a0140,22', 'Avstämt på öret']) {
    assert.ok(text.includes(expected), `PDF is missing ${expected}`);
  }
});

test('the PDF renders the same text every time and survives thousands of rows', async () => {
  const a = await pdfText(issued('en'));
  const b = await pdfText(issued('en'));
  assert.equal(a.text, b.text);
  const big = novemberFixture();
  for (let i = 0; i < 3000; i++) big[2].transactions.push(tx(big[2].payout.id, { gross: 1000 + i, fee: 25, at: '2026-11-12T10:00:00Z', order: `#${5000 + i}` }));
  const total = big[2].transactions.reduce((sum, t) => sum + Math.round(Number(t.net.amount) * 100), 0);
  big[2].payout.net.amount = `${Math.floor(total / 100)}.${String(total % 100).padStart(2, '0')}`;
  const report = issued('en', { payouts: big });
  assert.equal(report.content.payouts[2].transactions.length, 3002);
  const { buffer, text } = await pdfText(report);
  assert.ok(buffer.length > 10000);
  assert.ok(text.includes('#7999'));
  assert.ok(text.includes('(continued)'));
});

// ── Word and Excel ──────────────────────────────────────────────────────

const JSZip = require('jszip');
const ExcelJS = require('exceljs');
const { renderPayoutReportDocx } = require('../payoutReports/docx');
const { renderPayoutReportXlsx, _private: xlsxPrivate } = require('../payoutReports/xlsx');
const { fileName, renderReport, reportFormat } = require('../payoutReports/service');

function yearEndIssued(lang = 'en') {
  const payouts = novemberFixture();
  return issued(lang, { company: { ...COMPANY, report_language: lang, fiscal_year_end_month: 11 }, payouts, yearEndTransactions: payouts[3].transactions });
}

async function docxText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const xml = {};
  for (const name of Object.keys(zip.files)) if (name.endsWith('.xml')) xml[name] = await zip.file(name).async('string');
  const plain = (s) => s.replace(/<w:tab\/>/g, ' ').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&lt;/g, '<');
  return { xml, body: plain(xml['word/document.xml']), header: plain(xml['word/header1.xml'] || ''), footer: plain(xml['word/footer1.xml'] || '') };
}

test('the Word file has the identity in the page header, every figure, and real Word structure', async () => {
  const buffer = await renderPayoutReportDocx(yearEndIssued('en'));
  assert.equal(buffer.subarray(0, 2).toString(), 'PK');
  const { xml, body, header, footer } = await docxText(buffer);
  for (const expected of ['Sveto AB', 'Reg. no. 556722-6534', 'VAT no. SE556722653401', 'Report no. MS-2026-11', 'November 2026']) {
    assert.ok(header.includes(expected), `header is missing ${expected}`);
  }
  for (const expected of ['164044505425', '164500000001', '164500000002', '730.45', '1,457.98', '951.79', '3,140.22', '3,488.00', '-82.78',
    'Verified to the cent', 'Bank ref. SHOPIFY-7X2K9', '#1003', 'Europe/Stockholm', 'Year-end: November 2026', '#1006', '292.65']) {
    assert.ok(body.includes(expected), `Word body is missing ${expected}`);
  }
  assert.ok(footer.includes('Data fingerprint (SHA-256)'));
  const doc = xml['word/document.xml'];
  assert.match(xml['word/footer1.xml'], /NUMPAGES/);
  assert.match(xml['word/footer1.xml'], /PAGE/);
  assert.ok((doc.match(/<w:tblHeader\/>/g) || []).length >= 3, 'table header rows repeat on each page');
  assert.match(doc, /<w:pgSz w:w="11906" w:h="16838"/); // A4
  assert.match(doc, /<w:jc w:val="right"\/>/); // figures are right-aligned
});

test('the Swedish Word file uses Swedish labels and number format', async () => {
  const { body, header, xml } = await docxText(await renderPayoutReportDocx(issued('sv')));
  for (const expected of ['Org.nr 556722-6534', 'Momsreg.nr SE556722653401', 'november 2026']) assert.ok(header.includes(expected), expected);
  for (const expected of ['1\u00a0457,98', '3\u00a0140,22', 'Avstämt på öret']) assert.ok(body.includes(expected), expected);
  assert.match(xml['word/footer1.xml'], /Sida /);
});

test('the Excel file holds exact numbers, real dates and the report totals', async () => {
  const buffer = await renderPayoutReportXlsx(yearEndIssued('en'));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  assert.deepEqual(workbook.worksheets.map((s) => s.name), ['Summary', 'Payouts', 'Transactions', 'Year-end']);

  const payouts = workbook.getWorksheet('Payouts');
  assert.deepEqual(payouts.getRow(4).values.slice(1), ['Date', 'Payout ID', 'Sales', 'Refunds', 'Other', 'Fees', 'Net to bank', 'Bank ref']);
  const net = [5, 6, 7].map((r) => payouts.getCell(r, 7).value);
  assert.deepEqual(net, [730.45, 1457.98, 951.79]);
  assert.equal(payouts.getCell(5, 2).value, '164044505425'); // IDs stay text, never rounded
  assert.ok(payouts.getCell(5, 1).value instanceof Date);
  assert.equal(payouts.getCell(5, 1).numFmt, 'yyyy-mm-dd');
  assert.equal(payouts.getCell(5, 7).numFmt, '#,##0.00;-#,##0.00;#,##0.00');
  assert.equal(payouts.getCell(6, 8).value, 'SHOPIFY-7X2K9');
  assert.equal(payouts.getCell(8, 1).value, 'Total SEK');
  assert.equal(payouts.getCell(8, 7).value, 3140.22);
  assert.equal(payouts.views[0].state, 'frozen');
  assert.equal(payouts.views[0].ySplit, 4);
  assert.ok(payouts.autoFilter);
  assert.equal(payouts.pageSetup.paperSize, 9);

  const tx = workbook.getWorksheet('Transactions');
  let cents = 0;
  let rows = 0;
  for (let r = 5; r <= tx.rowCount; r++) {
    if (tx.getCell(r, 1).value === 'Total SEK') { assert.equal(tx.getCell(r, 8).value, 3140.22); break; }
    cents += Math.round(tx.getCell(r, 8).value * 100);
    rows += 1;
  }
  assert.equal(rows, 7);
  assert.equal(cents, 314022); // the transaction rows add up to the payouts

  const summary = workbook.getWorksheet('Summary');
  const values = [];
  summary.eachRow((row) => values.push(row.values.slice(1).join('|')));
  assert.ok(values.some((v) => v === 'Net paid to the bank (SEK)|3140.22'));
  assert.ok(values.some((v) => v.startsWith('Reg. no.|556722-6534')));
  assert.equal(workbook.getWorksheet('Year-end').getCell(5, 6).value, 292.65);
});

test('Excel never writes an amount that would read back differently', () => {
  assert.equal(xlsxPrivate.exactNumber('1457.98'), 1457.98);
  assert.equal(xlsxPrivate.exactNumber('-0.10'), -0.1);
  assert.equal(xlsxPrivate.exactNumber('1200'), 1200);
  assert.equal(xlsxPrivate.exactNumber('12345678901234567.89'), null); // beyond double precision: stays text
  assert.equal(xlsxPrivate.moneyFormat(0), '#,##0;-#,##0;#,##0');
});

test('every format is offered with its own file name; unknown formats are refused', async () => {
  const report = issued('en');
  assert.equal(fileName(report), 'Payout-report_matsilver-se_MS-2026-11.pdf');
  assert.equal(fileName(report, 'docx'), 'Payout-report_matsilver-se_MS-2026-11.docx');
  assert.equal(fileName(report, 'xlsx'), 'Payout-report_matsilver-se_MS-2026-11.xlsx');
  assert.throws(() => reportFormat('csv'), (error) => error.code === 'PAYOUT_REPORT_FORMAT_UNSUPPORTED' && error.statusCode === 400);
  const [pdf, docx, xlsx] = await Promise.all(['pdf', 'docx', 'xlsx'].map((f) => renderReport({ ...report, generated_at: new Date(report.generated_at) }, f)));
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  assert.equal(docx.subarray(0, 2).toString(), 'PK');
  assert.equal(xlsx.subarray(0, 2).toString(), 'PK');
});

test('Word and Excel survive thousands of rows', async () => {
  const big = novemberFixture();
  for (let i = 0; i < 3000; i++) big[2].transactions.push(tx(big[2].payout.id, { gross: 1000 + i, fee: 25, at: '2026-11-12T10:00:00Z', order: `#${5000 + i}` }));
  const total = big[2].transactions.reduce((sum, t) => sum + Math.round(Number(t.net.amount) * 100), 0);
  big[2].payout.net.amount = `${Math.floor(total / 100)}.${String(total % 100).padStart(2, '0')}`;
  const report = issued('en', { payouts: big });
  const { body } = await docxText(await renderPayoutReportDocx(report));
  assert.ok(body.includes('#7999'));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await renderPayoutReportXlsx(report));
  assert.equal(workbook.getWorksheet('Transactions').rowCount, 4 + 3007 + 1);
});

test('the e-mail states the month, store and net in the report language', () => {
  const message = reportEmail({ ...issued('en'), id: 'rep-1' });
  assert.equal(message.subject, 'Payout report November 2026 – Matsilver (MS-2026-11)');
  assert.match(message.text, /3 payouts to the bank, net 3,140\.22 SEK/);
  const sv = reportEmail({ ...issued('sv'), id: 'rep-1' });
  assert.match(sv.subject, /^Utbetalningsrapport november 2026/);
});

// ── delivery ─────────────────────────────────────────────────────────────

test('the due month starts on the 2nd (UTC)', () => {
  assert.equal(duePeriod(new Date('2026-12-01T23:59:59Z')), null);
  assert.equal(duePeriod(new Date('2026-12-02T00:00:00Z')), '2026-11');
  assert.equal(duePeriod(new Date('2027-01-15T10:00:00Z')), '2026-12');
});

test('delivery e-mails a provable month exactly once', async () => {
  const db = fakeDb({ profile: { store_id: STORE.id, ...COMPANY, fiscal_year_end_month: 6, auto_email: true, auto_email_enabled_at: new Date('2026-11-10T00:00:00Z'), recipients: ['owner@sveto.biz', 'accountant@example.se'] } });
  const sent = [];
  const generate = (database, args) => generatePayoutReport(database, { ...args, fetch: fakeFetch() });
  const deliver = (database, report, recipients, options) => emailReport(database, report, recipients, { ...options, sendMail: async (msg) => { sent.push(msg); return { provider: 'test' }; } });
  const first = await runPayoutReportDeliveries(db, { now: NOW, generate, deliver, logger: {} });
  assert.equal(first.emailed, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ['owner@sveto.biz', 'accountant@example.se']);
  assert.equal(sent[0].attachments[0].type, 'application/pdf');
  assert.match(sent[0].attachments[0].filename, /^Payout-report_matsilver-se_MS-2026-11\.pdf$/);
  assert.equal(Buffer.from(sent[0].attachments[0].content, 'base64').subarray(0, 5).toString(), '%PDF-');
  assert.ok(db.reports[0].emailed_at);
  const later = await runPayoutReportDeliveries(db, { now: new Date('2026-12-03T06:00:00Z'), generate, deliver, logger: {} });
  assert.equal(later.emailed, 0);
  assert.equal(sent.length, 1);
});

test('delivery never sends a pending month, retries after six hours, and skips months before it was switched on', async () => {
  const profile = { store_id: STORE.id, ...COMPANY, fiscal_year_end_month: 6, auto_email: true, auto_email_enabled_at: new Date('2026-11-10T00:00:00Z'), recipients: ['owner@sveto.biz'] };
  const db = fakeDb({ profile });
  const pendingData = novemberFixture();
  pendingData[2].payout.status = 'IN_TRANSIT';
  let fetch = fakeFetch(pendingData);
  const sent = [];
  const generate = (database, args) => generatePayoutReport(database, { ...args, fetch });
  const deliver = async (database, report, recipients) => { sent.push(recipients); await database.payout_reports.update({ where: { id: report.id }, data: { emailed_at: new Date() } }); };
  assert.equal((await runPayoutReportDeliveries(db, { now: NOW, generate, deliver, logger: {} })).waiting, 1);
  fetch = fakeFetch();
  assert.equal((await runPayoutReportDeliveries(db, { now: new Date('2026-12-02T08:00:00Z'), generate, deliver, logger: {} })).skipped, 1);
  assert.equal((await runPayoutReportDeliveries(db, { now: new Date('2026-12-02T12:00:01Z'), generate, deliver, logger: {} })).emailed, 1);
  assert.equal(sent.length, 1);

  const lateDb = fakeDb({ profile: { ...profile, auto_email_enabled_at: new Date('2026-12-01T09:00:00Z') } });
  assert.equal((await runPayoutReportDeliveries(lateDb, { now: NOW, generate, deliver, logger: {} })).skipped, 1);
});

// ── profile and mail ─────────────────────────────────────────────────────

test('the profile is validated and normalised', () => {
  const profile = normaliseProfileInput({
    legal_name: '  Sveto   AB ', org_number: '556722-6534', vat_number: 'SE556722653401', address_lines: ['Box 7019', '', '192 07 Sollentuna'],
    country: 'Sweden', report_language: 'sv', fiscal_year_end_month: '12', report_prefix: 'ms', auto_email: true, recipients: ['Info@Sveto.biz', 'info@sveto.biz'],
  });
  assert.equal(profile.legal_name, 'Sveto AB');
  assert.deepEqual(profile.address_lines, ['Box 7019', '192 07 Sollentuna']);
  assert.equal(profile.report_prefix, 'MS');
  assert.equal(profile.fiscal_year_end_month, 12);
  assert.deepEqual(profile.recipients, ['info@sveto.biz']);
  assert.throws(() => normaliseProfileInput({}), /Legal company name is required/);
  assert.throws(() => normaliseProfileInput({ legal_name: 'Sveto AB', auto_email: true }), /at least one e-mail/);
  assert.throws(() => normaliseProfileInput({ legal_name: 'Sveto AB', recipients: ['not-an-email'] }), /not a valid/);
  assert.throws(() => normaliseProfileInput({ legal_name: 'Sveto AB', fiscal_year_end_month: 13 }), /1 to 12/);
  assert.throws(() => normaliseProfileInput({ legal_name: 'Sveto AB', report_language: 'de' }), /English or Swedish/);
});

test('attachments reach Resend as base64 with a content type', async () => {
  let body;
  const http = { post: async (_url, payload) => { body = payload; return { status: 200, data: { id: 'm1' } }; } };
  await sendMail({ to: 'a@b.se', subject: 's', text: 't', attachments: [{ filename: 'r.pdf', content: 'JVBERi0=', type: 'application/pdf', disposition: 'attachment' }] },
    { env: { RESEND_API_KEY: 're_test', EMAIL_FROM: 'Revluma <reports@getrevluma.com>' }, http });
  assert.deepEqual(body.attachments, [{ filename: 'r.pdf', content: 'JVBERi0=', content_type: 'application/pdf' }]);
});
