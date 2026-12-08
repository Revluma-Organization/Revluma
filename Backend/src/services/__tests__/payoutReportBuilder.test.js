'use strict';

// Payout reports: exact money, store-time-zone months, and the proofs a
// report must pass before it can be issued.

const test = require('node:test');
const assert = require('node:assert/strict');

const money = require('../payoutReports/money');
const period = require('../payoutReports/period');
const { buildPayoutReport, fingerprint } = require('../payoutReports/builder');
const { novemberFixture, payout, tx, SHOP, COMPANY } = require('./fixtures/payoutReportFixture');

const NOW = new Date('2026-12-02T06:00:00Z');

function build(overrides = {}) {
  return buildPayoutReport({
    period: '2026-11', now: NOW, shop: SHOP, company: { ...COMPANY, fiscal_year_end_month: 6 },
    payouts: novemberFixture(), laterPayouts: [], yearEndTransactions: null, ...overrides,
  });
}

// ── money ────────────────────────────────────────────────────────────────

test('money is parsed digit by digit and never through a float', () => {
  assert.equal(money.parseMicros('0.1') + money.parseMicros('0.2'), money.parseMicros('0.3'));
  assert.equal(money.parseMicros('-1234.5'), -1234500000n);
  assert.equal(money.parseMicros('12.3400000'), 12340000n);
  assert.throws(() => money.parseMicros(0.1), /decimal string/);
  assert.throws(() => money.parseMicros('1e3'), /not a decimal/);
  assert.throws(() => money.parseMicros('1.0000001'), /six decimals/);
  assert.throws(() => money.parseMicros(''), /not a decimal/);
  assert.throws(() => money.parseMoneyV2({ amount: '1.00' }, 'net'), /currency/);
});

test('ten thousand transactions of 0.10 add up to exactly 1,000.00', () => {
  const values = Array.from({ length: 10000 }, () => money.parseMicros('0.10'));
  assert.equal(money.toDecimalString(money.sum(values), 'SEK'), '1000.00');
  // The float equivalent drifts; the report never uses floats.
  assert.notEqual(Array.from({ length: 10000 }, () => 0.1).reduce((a, b) => a + b, 0), 1000);
});

test('amounts are formatted per language and currency without rounding', () => {
  const v = money.parseMicros('-194149.65');
  assert.equal(money.formatAmount(v, 'SEK', 'en'), '-194,149.65');
  assert.equal(money.formatAmount(v, 'SEK', 'sv'), '-194\u00a0149,65');
  assert.equal(money.formatAmount(money.parseMicros('1500'), 'JPY', 'en'), '1,500');
  assert.equal(money.formatAmount(money.parseMicros('1.5'), 'KWD', 'en'), '1.500');
  // More precision than the currency shows is kept, never rounded away.
  assert.equal(money.formatAmount(money.parseMicros('1.005'), 'EUR', 'en'), '1.005');
});

// ── periods ──────────────────────────────────────────────────────────────

test('a month is bounded in the store time zone, across DST', () => {
  const nov = period.periodBounds('2026-11', 'Europe/Stockholm');
  assert.equal(nov.start.toISOString(), '2026-10-31T23:00:00.000Z');
  assert.equal(nov.end.toISOString(), '2026-11-30T23:00:00.000Z');
  assert.equal(nov.lastDay, '2026-11-30');
  const oct = period.periodBounds('2026-10', 'Europe/Stockholm');
  assert.equal(oct.start.toISOString(), '2026-09-30T22:00:00.000Z'); // summer time
  assert.equal(oct.end.toISOString(), '2026-10-31T23:00:00.000Z'); // winter time
  assert.equal(period.periodBounds('2026-02', 'America/New_York').lastDay, '2026-02-28');
  assert.equal(period.localDate('2026-11-30T23:30:00Z', 'Europe/Stockholm'), '2026-12-01');
  assert.equal(period.localDate('2026-12-01T04:00:00Z', 'America/Los_Angeles'), '2026-11-30');
  assert.equal(period.previousPeriod('2027-01'), '2026-12');
  assert.throws(() => period.assertPeriod('2026-13'), /2026-11/);
});

// ── a provable month ─────────────────────────────────────────────────────

test('November reconciles to the cent and is ready', () => {
  const report = build();
  assert.equal(report.status, 'ready', JSON.stringify(report.problems));
  const ids = report.content.payouts.map((p) => p.id);
  // 30 Nov 23:30 UTC is 1 Dec in Stockholm: a December payout.
  assert.deepEqual(ids, ['164044505425', '164500000001', '164500000002']);
  assert.deepEqual(report.content.totals, [{
    currency: 'SEK', count: 3,
    charges: '3488.00', refunds: '-250.00', other: '-15.00', fees: '-82.78', net: '3140.22',
  }]);
  const first = report.content.payouts[0];
  assert.equal(first.amount, '730.45');
  assert.equal(first.transactions[0].date, '2026-10-26'); // October sales paid out in November
  assert.equal(report.content.payouts[1].bank_reference, 'SHOPIFY-7X2K9');
  for (const p of report.content.payouts) {
    const nets = p.transactions.reduce((total, t) => total + money.parseMicros(t.net), 0n);
    assert.equal(money.toDecimalString(nets, 'SEK'), p.amount);
  }
  assert.equal(report.content.year_end, null);
});

test('the fingerprint is stable for the same data and changes with one cent', () => {
  const a = build();
  const reversed = novemberFixture().reverse().map(({ payout: p, transactions }) => ({ payout: p, transactions: [...transactions].reverse() }));
  const b = build({ payouts: reversed });
  assert.equal(a.fingerprint, b.fingerprint);
  assert.equal(a.fingerprint, fingerprint(a.content));
  const changed = novemberFixture();
  changed[1].payout.net.amount = '1457.99';
  changed[1].transactions[0].amount.amount = '1299.01';
  changed[1].transactions[0].net.amount = '1268.79';
  const c = build({ payouts: changed });
  assert.equal(c.status, 'ready');
  assert.notEqual(c.fingerprint, a.fingerprint);
});

// ── refusals ─────────────────────────────────────────────────────────────

test('a missing transaction blocks the report with the exact difference', () => {
  const payouts = novemberFixture();
  payouts[1].transactions.pop(); // the refund
  const report = build({ payouts });
  assert.equal(report.status, 'blocked');
  const issue = report.problems.find((p) => p.code === 'PAYOUT_DOES_NOT_RECONCILE');
  assert.equal(issue.payout_id, '164500000001');
  assert.equal(issue.transactions_total, '1707.98');
  assert.equal(issue.payout_amount, '1457.98');
});

test('a one-cent difference blocks the report', () => {
  const payouts = novemberFixture();
  payouts[2].payout.net.amount = '951.80';
  assert.equal(build({ payouts }).status, 'blocked');
});

test('a transaction whose net is not amount minus fee blocks the report', () => {
  const payouts = novemberFixture();
  payouts[2].transactions[0].fee.amount = '23.22';
  payouts[2].payout.net.amount = '951.79';
  const report = build({ payouts });
  assert.equal(report.status, 'blocked');
  assert.ok(report.problems.some((p) => p.code === 'TRANSACTION_ARITHMETIC'));
});

test('test-mode, foreign-currency and duplicated transactions block the report', () => {
  const testMode = novemberFixture();
  testMode[1].transactions[0].test = true;
  assert.ok(build({ payouts: testMode }).problems.some((p) => p.code === 'TRANSACTION_TEST_MODE'));

  const currency = novemberFixture();
  currency[1].transactions[0].fee.currencyCode = 'EUR';
  assert.ok(build({ payouts: currency }).problems.some((p) => p.code === 'TRANSACTION_CURRENCY_MISMATCH'));

  const duplicated = novemberFixture();
  const copy = JSON.parse(JSON.stringify(duplicated[1].transactions[0]));
  copy.associatedPayout.id = duplicated[2].payout.id;
  duplicated[2].transactions.push(copy);
  const report = build({ payouts: duplicated });
  assert.equal(report.status, 'blocked');
  assert.ok(report.problems.some((p) => p.code === 'TRANSACTION_DUPLICATED'));
});

test('transactions of other payouts and the transfer itself are ignored, and the payout still reconciles', () => {
  const payouts = novemberFixture();
  const stray = tx('gid://shopify/ShopifyPaymentsPayout/999', { gross: 100000, fee: 0, at: '2026-11-05T10:00:00Z' });
  const transfer = { ...tx(payouts[1].payout.id, { type: 'TRANSFER', gross: -145798, at: '2026-11-09T07:00:00Z' }), sourceType: 'TRANSFER' };
  payouts[1].transactions.push(stray, transfer);
  const report = build({ payouts });
  assert.equal(report.status, 'ready', JSON.stringify(report.problems));
  assert.deepEqual(report.content.payouts[1].transactions_dropped, { other_payouts: 1, transfers: 1 });
});

test('a payout still in transit holds the report back; nothing is issued', () => {
  const payouts = novemberFixture();
  payouts[2].payout.status = 'IN_TRANSIT';
  payouts[2].transactions = null;
  const report = build({ payouts });
  assert.equal(report.status, 'pending');
  assert.equal(report.problems[0].code, 'PAYOUT_NOT_FINAL');
});

test('an unfinished month is pending', () => {
  assert.equal(build({ now: new Date('2026-11-30T22:59:59Z') }).status, 'pending');
  assert.equal(build({ now: new Date('2026-11-30T23:00:00Z') }).status, 'ready');
});

test('failed and cancelled payouts are listed, excluded from totals, and do not block', () => {
  const payouts = novemberFixture();
  payouts[2].payout.status = 'FAILED';
  payouts[2].transactions = null;
  const report = build({ payouts });
  assert.equal(report.status, 'ready');
  assert.deepEqual(report.content.excluded_payouts, [{ id: '164500000002', date: '2026-11-16', status: 'FAILED', amount: '951.79', currency: 'SEK' }]);
  assert.equal(report.content.totals[0].count, 2);
  assert.equal(report.content.totals[0].net, '2188.43');
});

test('an unknown payout status or unreadable amount blocks the report', () => {
  const unknown = novemberFixture();
  unknown[1].payout.status = 'MYSTERY';
  assert.ok(build({ payouts: unknown }).problems.some((p) => p.code === 'PAYOUT_STATUS_UNKNOWN'));
  const unreadable = novemberFixture();
  unreadable[1].transactions[0].amount.amount = '12,50';
  assert.ok(build({ payouts: unreadable }).problems.some((p) => p.code === 'TRANSACTION_AMOUNT_INVALID'));
});

test('a withdrawal reconciles against a negative balance movement', () => {
  const payouts = [payout(170000000001, {
    issuedAt: '2026-11-12T07:00:00Z', direction: 'WITHDRAWAL', netCents: 5000,
    transactions: [{ type: 'REFUND', gross: -5000, fee: 0, at: '2026-11-11T09:00:00Z', order: '#1100' }],
  })];
  const report = build({ payouts });
  assert.equal(report.status, 'ready', JSON.stringify(report.problems));
  assert.equal(report.content.payouts[0].amount, '-50.00');
  assert.equal(report.content.totals[0].net, '-50.00');
});

test('a month without payouts is a valid, empty report', () => {
  const report = build({ payouts: [] });
  assert.equal(report.status, 'ready');
  assert.deepEqual(report.content.totals, []);
});

// ── year-end ─────────────────────────────────────────────────────────────

test('the fiscal year-end month lists sales paid out after the period', () => {
  const payouts = novemberFixture();
  const december = payouts[3];
  const unpaid = tx('gid://shopify/ShopifyPaymentsPayout/165', { gross: 5000, fee: 120, at: '2026-11-30T20:00:00Z', order: '#1999', payoutStatus: 'SCHEDULED' });
  const paidInNovember = payouts[2].transactions[0];
  const october = payouts[0].transactions[0];
  const report = build({
    company: { ...COMPANY, fiscal_year_end_month: 11 },
    payouts,
    laterPayouts: [december.payout],
    yearEndTransactions: [...december.transactions, unpaid, paidInNovember, october],
  });
  assert.equal(report.status, 'ready', JSON.stringify(report.problems));
  const ye = report.content.year_end;
  assert.deepEqual(ye.transactions.map((t) => [t.order, t.payout_id, t.payout_date, t.payout_status]), [
    ['#1006', '164500000003', '2026-12-01', 'PAID'],
    ['#1999', '165', null, 'SCHEDULED'],
  ]);
  assert.deepEqual(ye.totals, [{ currency: 'SEK', count: 2, charges: '350.00', refunds: '0.00', other: '0.00', fees: '-8.55', net: '341.45' }]);
});

test('the year-end month refuses to issue without year-end data', () => {
  const report = build({ company: { ...COMPANY, fiscal_year_end_month: 11 }, yearEndTransactions: null });
  assert.equal(report.status, 'blocked');
  assert.ok(report.problems.some((p) => p.code === 'YEAR_END_MISSING'));
});
