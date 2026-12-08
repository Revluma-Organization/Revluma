'use strict';

// Read-only access to Shopify Payments payouts and balance transactions
// through the GraphQL Admin API. Scopes: read_shopify_payments_payouts and
// read_shopify_payments_accounts (declared in shopify-app/shopify.app.toml).
//
// This module only fetches and paginates. It decides nothing about money:
// every completeness and reconciliation rule lives in builder.js, which
// refuses to issue a report the fetched data does not prove.

const { shopifyGraphql } = require('../shopifyGraphql');

const PAGE_SIZE = 100;
const MAX_PAGES = 400; // 40,000 rows per query; a report beyond that is refused, never truncated.
const REQUIRED_SCOPES = ['read_shopify_payments_payouts'];

const MONEY = 'amount currencyCode';

const SHOP_QUERY = `query PayoutReportShop {
  shop { name myshopifyDomain currencyCode ianaTimezone }
  shopifyPaymentsAccount { activated defaultCurrency country }
}`;

const PAYOUTS_QUERY = `query PayoutReportPayouts($first: Int!, $after: String, $query: String) {
  shopifyPaymentsAccount {
    payouts(first: $first, after: $after, query: $query) {
      nodes {
        id
        legacyResourceId
        issuedAt
        status
        transactionType
        externalTraceId
        net { ${MONEY} }
        summary {
          chargesGross { ${MONEY} }
          chargesFee { ${MONEY} }
          refundsFeeGross { ${MONEY} }
          refundsFee { ${MONEY} }
          adjustmentsGross { ${MONEY} }
          adjustmentsFee { ${MONEY} }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const TRANSACTIONS_QUERY = `query PayoutReportTransactions($first: Int!, $after: String, $query: String) {
  shopifyPaymentsAccount {
    balanceTransactions(first: $first, after: $after, query: $query, hideTransfers: true) {
      nodes {
        id
        type
        test
        transactionDate
        sourceType
        sourceId
        sourceOrderTransactionId
        adjustmentReason
        amount { ${MONEY} }
        fee { ${MONEY} }
        net { ${MONEY} }
        associatedOrder { id name }
        associatedPayout { id status }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

class PayoutFetchError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    Object.assign(this, details);
  }
}

function missingScopes(store) {
  const granted = new Set(String(store?.granted_scopes || '').split(',').map((scope) => scope.trim()).filter(Boolean));
  // A store row without recorded scopes is not refused here: Shopify itself
  // answers ACCESS_DENIED, which is reported precisely.
  if (granted.size === 0) return [];
  return REQUIRED_SCOPES.filter((scope) => !granted.has(scope));
}

function quoteTime(date) {
  return `'${new Date(date).toISOString().replace(/\.\d{3}Z$/, 'Z')}'`;
}

function account(data) {
  if (!data?.shopifyPaymentsAccount) {
    throw new PayoutFetchError('SHOPIFY_PAYMENTS_NOT_ACTIVE', 'This store does not use Shopify Payments, so Shopify has no payouts to report.');
  }
  return data.shopifyPaymentsAccount;
}

async function paginate(store, query, variables, pick, { graphql = shopifyGraphql, label }) {
  const rows = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await graphql(store, query, { ...variables, first: PAGE_SIZE, after }, { timeoutMs: 30000 });
    const connection = pick(account(data));
    if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) {
      throw new PayoutFetchError('SHOPIFY_RESPONSE_MALFORMED', `Shopify returned an unexpected ${label} response.`);
    }
    rows.push(...connection.nodes);
    if (!connection.pageInfo.hasNextPage) return rows;
    after = connection.pageInfo.endCursor;
    if (!after) throw new PayoutFetchError('SHOPIFY_RESPONSE_MALFORMED', `Shopify reported more ${label} without a cursor.`);
  }
  throw new PayoutFetchError('PAYOUT_REPORT_TOO_LARGE', `More than ${PAGE_SIZE * MAX_PAGES} ${label} in one query; the report was not issued rather than truncated.`);
}

async function fetchShop(store, { graphql = shopifyGraphql } = {}) {
  const data = await graphql(store, SHOP_QUERY, {}, { timeoutMs: 20000 });
  const payments = account(data);
  if (!data.shop?.ianaTimezone) throw new PayoutFetchError('SHOPIFY_RESPONSE_MALFORMED', 'Shopify did not return the store time zone.');
  return {
    name: data.shop.name || store.shop_domain,
    domain: data.shop.myshopifyDomain || store.shop_domain,
    currency: data.shop.currencyCode || payments.defaultCurrency || null,
    timeZone: data.shop.ianaTimezone,
    paymentsActivated: payments.activated === true,
    paymentsCountry: payments.country || null,
    paymentsCurrency: payments.defaultCurrency || null,
  };
}

/** Every payout issued at or after `from` (UTC instant). */
async function fetchPayoutsSince(store, from, options = {}) {
  return paginate(store, PAYOUTS_QUERY, { query: `issued_at:>=${quoteTime(from)}` }, (acct) => acct.payouts, { ...options, label: 'payouts' });
}

/** Balance transactions Shopify assigns to one payout. */
async function fetchPayoutTransactions(store, payout, options = {}) {
  const legacyId = String(payout.legacyResourceId || '').trim();
  if (!/^\d+$/.test(legacyId)) throw new PayoutFetchError('SHOPIFY_RESPONSE_MALFORMED', 'A payout has no numeric ID.');
  return paginate(store, TRANSACTIONS_QUERY, { query: `payments_transfer_id:${legacyId}` }, (acct) => acct.balanceTransactions, { ...options, label: 'transactions' });
}

/** Balance transactions processed in [from, to). */
async function fetchTransactionsProcessedBetween(store, from, to, options = {}) {
  const query = `processed_at:>=${quoteTime(from)} processed_at:<${quoteTime(to)}`;
  return paginate(store, TRANSACTIONS_QUERY, { query }, (acct) => acct.balanceTransactions, { ...options, label: 'transactions' });
}

module.exports = {
  PAGE_SIZE, MAX_PAGES, REQUIRED_SCOPES, SHOP_QUERY, PAYOUTS_QUERY, TRANSACTIONS_QUERY,
  PayoutFetchError, missingScopes, fetchShop, fetchPayoutsSince, fetchPayoutTransactions, fetchTransactionsProcessedBetween,
};
