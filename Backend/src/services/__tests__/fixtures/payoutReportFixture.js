'use strict';

// Shopify-shaped payout data for payout report tests. Amounts are decimal
// strings, exactly as the GraphQL Admin API returns MoneyV2.

const money = (amount, currencyCode = 'SEK') => ({ amount, currencyCode });

function cents(value) {
  const negative = value < 0;
  const abs = Math.abs(value);
  return `${negative ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

let txSeq = 1000;

/** A balance transaction. gross/fee are integer cents; net = gross - fee. */
function tx(payoutGid, { type = 'CHARGE', gross, fee = 0, at, order = null, currency = 'SEK', test = false, payoutStatus = 'PAID', id } = {}) {
  txSeq += 1;
  return {
    id: `gid://shopify/ShopifyPaymentsBalanceTransaction/${id || txSeq}`,
    type,
    test,
    transactionDate: at,
    sourceType: type === 'REFUND' ? 'REFUND' : type === 'CHARGE' ? 'CHARGE' : 'ADJUSTMENT',
    sourceId: String(txSeq),
    sourceOrderTransactionId: String(txSeq),
    adjustmentReason: null,
    amount: money(cents(gross), currency),
    fee: money(cents(fee), currency),
    net: money(cents(gross - fee), currency),
    associatedOrder: order ? { id: `gid://shopify/Order/${txSeq}`, name: order } : null,
    associatedPayout: payoutGid ? { id: payoutGid, status: payoutStatus } : { id: null, status: null },
  };
}

function payout(legacyId, { issuedAt, status = 'PAID', transactions = [], netCents, currency = 'SEK', direction = 'DEPOSIT', trace = null } = {}) {
  const gid = `gid://shopify/ShopifyPaymentsPayout/${legacyId}`;
  const txs = transactions.map((t) => tx(gid, { currency, ...t }));
  const sumCents = transactions.reduce((total, t) => total + (t.gross - (t.fee || 0)), 0);
  return {
    payout: {
      id: gid,
      legacyResourceId: String(legacyId),
      issuedAt,
      status,
      transactionType: direction,
      externalTraceId: trace,
      net: money(cents(netCents === undefined ? Math.abs(sumCents) : netCents), currency),
      summary: null,
    },
    transactions: txs,
  };
}

/** A November 2026 month for a Stockholm store: four weekly payouts. */
function novemberFixture() {
  txSeq = 1000;
  return [
    payout(164044505425, { issuedAt: '2026-11-02T07:00:00Z', transactions: [
      { gross: 49900, fee: 1205, at: '2026-10-26T10:00:00Z', order: '#1001' },
      { gross: 25000, fee: 650, at: '2026-10-28T12:30:00Z', order: '#1002' },
    ] }),
    payout(164500000001, { issuedAt: '2026-11-09T07:00:00Z', trace: 'SHOPIFY-7X2K9', transactions: [
      { gross: 129900, fee: 3022, at: '2026-11-02T09:15:00Z', order: '#1003' },
      { gross: 45000, fee: 1080, at: '2026-11-03T18:40:00Z', order: '#1004' },
      { type: 'REFUND', gross: -25000, fee: 0, at: '2026-11-04T08:00:00Z', order: '#1002' },
    ] }),
    payout(164500000002, { issuedAt: '2026-11-16T07:00:00Z', transactions: [
      { gross: 99000, fee: 2321, at: '2026-11-10T11:00:00Z', order: '#1005' },
      { type: 'ADJUSTMENT', gross: -1500, fee: 0, at: '2026-11-11T11:00:00Z' },
    ] }),
    // Issued 30 Nov 23:30 UTC = 1 Dec 00:30 in Stockholm: a December payout.
    payout(164500000003, { issuedAt: '2026-11-30T23:30:00Z', transactions: [
      { gross: 30000, fee: 735, at: '2026-11-24T10:00:00Z', order: '#1006' },
    ] }),
  ];
}

const SHOP = { name: 'Matsilver', domain: 'matsilver-se.myshopify.com', currency: 'SEK', timeZone: 'Europe/Stockholm' };
const COMPANY = {
  legal_name: 'Sveto AB', org_number: '556722-6534', vat_number: 'SE556722653401',
  address_lines: ['Box 7019', '192 07 Sollentuna'], country: 'Sweden', report_language: 'en', fiscal_year_end_month: 12, report_prefix: 'MS',
};

module.exports = { money, cents, tx, payout, novemberFixture, SHOP, COMPANY };
