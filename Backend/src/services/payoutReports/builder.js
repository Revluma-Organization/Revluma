'use strict';

// Builds the payout report from Shopify data and proves it before it can be
// issued. Pure: no I/O, no clock other than the `now` passed in.
//
// A report is issued only when every one of these holds, to the micro-unit:
//
//   1. The month is over in the store's time zone.
//   2. Every payout issued in the month has a final status. Payouts still
//      scheduled or in transit hold the report back ("pending").
//   3. For every paid payout:
//        - each transaction belongs to that payout (Shopify's own link),
//        - each transaction is live (not test mode) and in the payout currency,
//        - each transaction's net equals its amount minus its fee,
//        - no transaction appears in two payouts,
//        - the transactions' nets add up exactly to the amount Shopify paid.
//
// Anything else is a refusal with a precise reason ("blocked"), never a
// best-effort document. Failed and cancelled payouts are listed and
// excluded, because no money reached the bank.

const crypto = require('crypto');
const { parseMoneyV2, toDecimalString, sum } = require('./money');
const { localDate, localPeriod, periodBounds, periodClosed, monthOf } = require('./period');

const BUILDER_VERSION = 'payout-report-v1';
const FINAL_PAID = 'PAID';
const NOT_PAID_FINAL = new Set(['FAILED', 'CANCELED']);
const IN_FLIGHT = new Set(['SCHEDULED', 'IN_TRANSIT']);

function gidTail(gid) {
  const match = /\/(\d+)$/.exec(String(gid || ''));
  return match ? match[1] : String(gid || '');
}

function isTransfer(tx) {
  return String(tx.type || '').toUpperCase() === 'TRANSFER' || String(tx.sourceType || '').toUpperCase() === 'TRANSFER';
}

function category(type) {
  const value = String(type || '').toUpperCase();
  if (value === 'CHARGE') return 'charges';
  if (value === 'REFUND') return 'refunds';
  return 'other';
}

function emptyTotals() {
  return { charges: 0n, refunds: 0n, other: 0n, fees: 0n, net: 0n, count: 0 };
}

function addTotals(target, source) {
  target.charges += source.charges;
  target.refunds += source.refunds;
  target.other += source.other;
  target.fees += source.fees;
  target.net += source.net;
  target.count += source.count;
}

function serialiseTotals(totals, currency) {
  return {
    currency,
    count: totals.count,
    charges: toDecimalString(totals.charges, currency),
    refunds: toDecimalString(totals.refunds, currency),
    other: toDecimalString(totals.other, currency),
    fees: toDecimalString(totals.fees, currency),
    net: toDecimalString(totals.net, currency),
  };
}

function problem(code, message, extra = {}) {
  return { code, message, ...extra };
}

function normaliseTransaction(raw, timeZone) {
  const amount = parseMoneyV2(raw.amount, 'amount');
  const fee = parseMoneyV2(raw.fee, 'fee');
  const net = parseMoneyV2(raw.net, 'net');
  return {
    raw,
    id: String(raw.id || ''),
    type: String(raw.type || 'UNKNOWN').toUpperCase(),
    test: raw.test === true,
    processedAt: raw.transactionDate,
    date: localDate(raw.transactionDate, timeZone),
    orderName: raw.associatedOrder?.name || null,
    orderId: raw.associatedOrder?.id ? gidTail(raw.associatedOrder.id) : null,
    adjustmentReason: raw.adjustmentReason || null,
    payoutId: raw.associatedPayout?.id || null,
    payoutStatus: raw.associatedPayout?.status || null,
    amount, fee, net,
  };
}

function sortTransactions(rows) {
  return rows.sort((a, b) => (a.processedAt < b.processedAt ? -1 : a.processedAt > b.processedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Validate one paid payout and its transactions. Returns { payout, problems }.
 */
function buildPayout(rawPayout, rawTransactions, timeZone, seenTransactionIds) {
  const problems = [];
  const payoutId = String(rawPayout.id);
  const legacyId = String(rawPayout.legacyResourceId || gidTail(rawPayout.id));
  const ref = { payout_id: legacyId };
  let net;
  try {
    net = parseMoneyV2(rawPayout.net, 'payout net');
  } catch (error) {
    return { payout: null, problems: [problem('PAYOUT_AMOUNT_INVALID', `Payout ${legacyId}: Shopify's payout amount could not be read exactly (${error.message}).`, ref)] };
  }
  const currency = net.currency;
  const direction = String(rawPayout.transactionType || 'DEPOSIT').toUpperCase();
  if (direction !== 'DEPOSIT' && direction !== 'WITHDRAWAL') {
    problems.push(problem('PAYOUT_DIRECTION_UNKNOWN', `Payout ${legacyId}: unknown payout direction ${direction}.`, ref));
  }
  // A withdrawal moves money from the bank back to Shopify: its transactions
  // add up to a negative balance movement of the payout's size.
  const expected = direction === 'WITHDRAWAL' ? -(net.micros < 0n ? -net.micros : net.micros) : net.micros;

  const transactions = [];
  let foreignDropped = 0;
  let transfersDropped = 0;
  for (const raw of rawTransactions) {
    if (raw?.associatedPayout?.id && raw.associatedPayout.id !== payoutId) { foreignDropped += 1; continue; }
    if (isTransfer(raw)) { transfersDropped += 1; continue; }
    let tx;
    try {
      tx = normaliseTransaction(raw, timeZone);
    } catch (error) {
      problems.push(problem('TRANSACTION_AMOUNT_INVALID', `Payout ${legacyId}: transaction ${gidTail(raw?.id)} could not be read exactly (${error.message}).`, ref));
      continue;
    }
    if (!tx.payoutId) {
      problems.push(problem('TRANSACTION_UNLINKED', `Payout ${legacyId}: transaction ${gidTail(tx.id)} has no payout link from Shopify.`, ref));
    }
    if (tx.test) problems.push(problem('TRANSACTION_TEST_MODE', `Payout ${legacyId}: transaction ${gidTail(tx.id)} is a test-mode transaction.`, ref));
    if (tx.amount.currency !== currency || tx.fee.currency !== currency || tx.net.currency !== currency) {
      problems.push(problem('TRANSACTION_CURRENCY_MISMATCH', `Payout ${legacyId}: transaction ${gidTail(tx.id)} is not in the payout currency ${currency}.`, ref));
    }
    if (tx.amount.micros - tx.fee.micros !== tx.net.micros) {
      problems.push(problem('TRANSACTION_ARITHMETIC', `Payout ${legacyId}: transaction ${gidTail(tx.id)} net is not amount minus fee.`, ref));
    }
    if (seenTransactionIds.has(tx.id)) {
      problems.push(problem('TRANSACTION_DUPLICATED', `Transaction ${gidTail(tx.id)} appears in more than one payout.`, ref));
    }
    seenTransactionIds.add(tx.id);
    transactions.push(tx);
  }
  sortTransactions(transactions);

  const totals = emptyTotals();
  for (const tx of transactions) {
    totals[category(tx.type)] += tx.amount.micros;
    totals.fees -= tx.fee.micros; // shown as a deduction
    totals.net += tx.net.micros;
  }
  totals.count = 1;
  const transactionSum = sum(transactions.map((tx) => tx.net.micros));
  if (transactionSum !== expected) {
    problems.push(problem('PAYOUT_DOES_NOT_RECONCILE',
      `Payout ${legacyId}: its transactions add up to ${toDecimalString(transactionSum, currency)} ${currency}, but Shopify paid ${toDecimalString(expected, currency)} ${currency}.`,
      { ...ref, transactions_total: toDecimalString(transactionSum, currency), payout_amount: toDecimalString(expected, currency) }));
  }
  if (totals.charges + totals.refunds + totals.other + totals.fees !== totals.net) {
    problems.push(problem('PAYOUT_BREAKDOWN_INCONSISTENT', `Payout ${legacyId}: the breakdown does not add up to the net.`, ref));
  }

  return {
    problems,
    totalsMicros: totals,
    payout: {
      id: legacyId,
      gid: payoutId,
      issued_at: rawPayout.issuedAt,
      date: localDate(rawPayout.issuedAt, timeZone),
      status: FINAL_PAID,
      direction,
      currency,
      amount: toDecimalString(expected, currency),
      bank_reference: rawPayout.externalTraceId || null,
      transactions_dropped: { other_payouts: foreignDropped, transfers: transfersDropped },
      shopify_summary: rawPayout.summary || null,
      totals: serialiseTotals(totals, currency),
      transactions: transactions.map((tx) => ({
        id: gidTail(tx.id),
        date: tx.date,
        processed_at: tx.processedAt,
        type: tx.type,
        order: tx.orderName,
        order_id: tx.orderId,
        adjustment_reason: tx.adjustmentReason,
        amount: toDecimalString(tx.amount.micros, currency),
        fee: toDecimalString(-tx.fee.micros, currency),
        net: toDecimalString(tx.net.micros, currency),
      })),
    },
  };
}

/**
 * Year-end cut-off: transactions processed inside the period whose money is
 * not in any payout of this report (it reaches the bank in a later payout,
 * or has not been paid out yet).
 */
function buildYearEnd(rawTransactions, { period, timeZone, paidPayoutIds, laterPayouts }) {
  const problems = [];
  const laterById = new Map((laterPayouts || []).map((p) => [String(p.id), p]));
  const rows = [];
  const totals = new Map();
  for (const raw of rawTransactions || []) {
    if (isTransfer(raw) || raw?.test === true) continue;
    let tx;
    try {
      tx = normaliseTransaction(raw, timeZone);
    } catch (error) {
      problems.push(problem('YEAR_END_AMOUNT_INVALID', `Year-end: transaction ${gidTail(raw?.id)} could not be read exactly (${error.message}).`));
      continue;
    }
    if (localPeriod(tx.processedAt, timeZone) !== period) continue;
    if (tx.payoutId && paidPayoutIds.has(tx.payoutId)) continue;
    const currency = tx.net.currency;
    if (tx.amount.currency !== currency || tx.fee.currency !== currency) {
      problems.push(problem('YEAR_END_CURRENCY_MISMATCH', `Year-end: transaction ${gidTail(tx.id)} mixes currencies.`));
      continue;
    }
    if (tx.amount.micros - tx.fee.micros !== tx.net.micros) {
      problems.push(problem('YEAR_END_ARITHMETIC', `Year-end: transaction ${gidTail(tx.id)} net is not amount minus fee.`));
      continue;
    }
    const later = tx.payoutId ? laterById.get(tx.payoutId) : null;
    rows.push({ tx, later, currency });
    const t = totals.get(currency) || emptyTotals();
    t[category(tx.type)] += tx.amount.micros;
    t.fees -= tx.fee.micros;
    t.net += tx.net.micros;
    t.count += 1;
    totals.set(currency, t);
  }
  rows.sort((a, b) => (a.tx.processedAt < b.tx.processedAt ? -1 : a.tx.processedAt > b.tx.processedAt ? 1 : a.tx.id < b.tx.id ? -1 : 1));
  return {
    problems,
    section: {
      period,
      transactions: rows.map(({ tx, later, currency }) => ({
        id: gidTail(tx.id),
        date: tx.date,
        type: tx.type,
        order: tx.orderName,
        currency,
        amount: toDecimalString(tx.amount.micros, currency),
        fee: toDecimalString(-tx.fee.micros, currency),
        net: toDecimalString(tx.net.micros, currency),
        payout_id: tx.payoutId ? gidTail(tx.payoutId) : null,
        payout_date: later ? later.date : null,
        payout_status: later ? later.status : (tx.payoutStatus || null),
      })),
      totals: [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, t]) => serialiseTotals(t, currency)),
    },
  };
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

function fingerprint(content) {
  return crypto.createHash('sha256').update(canonical(content)).digest('hex');
}

/**
 * input = {
 *   period, now, shop: { name, domain, currency, timeZone },
 *   company: { legal_name, org_number, vat_number, address_lines[], country,
 *              report_language, fiscal_year_end_month, report_prefix },
 *   payouts: [{ payout: <Shopify payout>, transactions: [<Shopify tx>] | null }],
 *   laterPayouts: [<Shopify payout>]            // issued after the period
 *   yearEndTransactions: [<Shopify tx>] | null  // fiscal year-end month only
 * }
 */
function buildPayoutReport(input) {
  const { period, now, shop, company } = input;
  const timeZone = shop.timeZone;
  const bounds = periodBounds(period, timeZone);
  const problems = [];
  const pending = [];

  if (!periodClosed(period, now, timeZone)) {
    pending.push(problem('PERIOD_NOT_CLOSED', `${period} is not over yet in the store's time zone (${timeZone}).`));
  }

  const inPeriod = (input.payouts || []).filter(({ payout }) => localPeriod(payout.issuedAt, timeZone) === period);
  inPeriod.sort((a, b) => (a.payout.issuedAt < b.payout.issuedAt ? -1 : a.payout.issuedAt > b.payout.issuedAt ? 1 : String(a.payout.id) < String(b.payout.id) ? -1 : 1));

  const seenPayouts = new Set();
  const seenTransactions = new Set();
  const paid = [];
  const excluded = [];
  const totalsByCurrency = new Map();
  for (const { payout, transactions } of inPeriod) {
    const legacyId = String(payout.legacyResourceId || gidTail(payout.id));
    if (seenPayouts.has(payout.id)) {
      problems.push(problem('PAYOUT_DUPLICATED', `Payout ${legacyId} was returned twice by Shopify.`, { payout_id: legacyId }));
      continue;
    }
    seenPayouts.add(payout.id);
    const status = String(payout.status || '').toUpperCase();
    if (IN_FLIGHT.has(status)) {
      pending.push(problem('PAYOUT_NOT_FINAL', `Payout ${legacyId} is ${status.toLowerCase().replace('_', ' ')}; the report waits until Shopify marks it paid.`, { payout_id: legacyId }));
      continue;
    }
    if (NOT_PAID_FINAL.has(status)) {
      let amount = null;
      let currency = null;
      try { const net = parseMoneyV2(payout.net, 'payout net'); amount = toDecimalString(net.micros, net.currency); currency = net.currency; } catch { /* listed without amount */ }
      excluded.push({ id: legacyId, date: localDate(payout.issuedAt, timeZone), status, amount, currency });
      continue;
    }
    if (status !== FINAL_PAID) {
      problems.push(problem('PAYOUT_STATUS_UNKNOWN', `Payout ${legacyId} has an unknown status ${status || '(none)'}.`, { payout_id: legacyId }));
      continue;
    }
    if (!Array.isArray(transactions)) {
      problems.push(problem('PAYOUT_TRANSACTIONS_MISSING', `Payout ${legacyId}: its transactions were not retrieved.`, { payout_id: legacyId }));
      continue;
    }
    const built = buildPayout(payout, transactions, timeZone, seenTransactions);
    problems.push(...built.problems);
    if (!built.payout) continue;
    paid.push(built.payout);
    const t = totalsByCurrency.get(built.payout.currency) || emptyTotals();
    addTotals(t, built.totalsMicros);
    totalsByCurrency.set(built.payout.currency, t);
  }

  let yearEnd = null;
  const fiscalYearEnd = Number(company?.fiscal_year_end_month) || 12;
  if (monthOf(period) === fiscalYearEnd) {
    if (!Array.isArray(input.yearEndTransactions)) {
      problems.push(problem('YEAR_END_MISSING', 'This is the last month of the fiscal year, but the year-end transactions were not retrieved.'));
    } else {
      const laterPayouts = (input.laterPayouts || []).map((p) => ({
        id: p.id, date: localDate(p.issuedAt, timeZone), status: String(p.status || '').toUpperCase(),
      }));
      const built = buildYearEnd(input.yearEndTransactions, {
        period, timeZone, paidPayoutIds: new Set(paid.map((p) => p.gid)), laterPayouts,
      });
      problems.push(...built.problems);
      yearEnd = built.section;
    }
  }

  const totals = [...totalsByCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, t]) => serialiseTotals(t, currency));
  const content = {
    builder: BUILDER_VERSION,
    period,
    period_first_day: bounds.firstDay,
    period_last_day: bounds.lastDay,
    time_zone: timeZone,
    store: { name: shop.name, domain: shop.domain, currency: shop.currency },
    company: {
      legal_name: company.legal_name,
      org_number: company.org_number || null,
      vat_number: company.vat_number || null,
      address_lines: company.address_lines || [],
      country: company.country || null,
    },
    language: company.report_language === 'sv' ? 'sv' : 'en',
    fiscal_year_end_month: fiscalYearEnd,
    payouts: paid,
    excluded_payouts: excluded,
    totals,
    year_end: yearEnd,
  };

  const status = problems.length > 0 ? 'blocked' : pending.length > 0 ? 'pending' : 'ready';
  return {
    status,
    problems: [...problems, ...pending],
    content,
    fingerprint: fingerprint(content),
  };
}

module.exports = { BUILDER_VERSION, buildPayoutReport, fingerprint, canonical, gidTail, _private: { buildPayout, buildYearEnd, category } };
