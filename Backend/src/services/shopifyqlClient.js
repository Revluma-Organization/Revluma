'use strict';

// ShopifyQL over the GraphQL Admin API (shopifyqlQuery, API 2025-10+).
//
// Requirements Shopify enforces on every call:
// - the read_reports access scope, and
// - Level 2 protected customer data approval for the app,
// otherwise Shopify answers "Access denied for shopifyqlQuery field".
//
// Queries are built here from allowlisted metrics and dimensions only. Nothing
// a merchant or a model supplies is ever interpolated into ShopifyQL.

const { shopifyGraphql } = require('./shopifyGraphql');

const SHOPIFYQL_DOCUMENT = `query RevlumaShopifyQL($query: String!) {
  shopifyqlQuery(query: $query) {
    tableData { columns { name dataType displayName } rows }
    parseErrors
  }
}`;

// Sessions-schema metrics mapped to funnel_daily_snapshots columns.
const SESSION_METRICS = Object.freeze({
  sessions: 'sessions',
  online_store_visitors: 'visitors',
  sessions_with_cart_additions: 'cart_sessions',
  sessions_that_reached_checkout: 'checkout_sessions',
  sessions_that_completed_checkout: 'completed_sessions',
  bounces: 'bounces',
  pageviews: 'pageviews',
  average_session_duration: 'avg_session_seconds',
});

// Dimensions Revluma splits the funnel by. landing_page_path has the highest
// cardinality, so it is read over a shorter window (see funnelSnapshotService).
const SESSION_DIMENSIONS = Object.freeze([
  'referrer_source',
  'session_device_type',
  'session_device_browser',
  'session_device_os',
  'session_country',
  'landing_page_path',
]);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 5000;

function shopifyqlError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

/**
 * Build a human-sessions funnel query.
 * dimension === 'total' returns one row per day for the whole store.
 */
function buildSessionsQuery({ dimension = 'total', since, until, limit = MAX_ROWS }) {
  if (!DATE.test(String(since)) || !DATE.test(String(until))) {
    throw shopifyqlError('SHOPIFYQL_INVALID_WINDOW', 'since and until must be YYYY-MM-DD dates');
  }
  if (since > until) throw shopifyqlError('SHOPIFYQL_INVALID_WINDOW', 'since must not be after until');
  if (dimension !== 'total' && !SESSION_DIMENSIONS.includes(dimension)) {
    throw shopifyqlError('SHOPIFYQL_INVALID_DIMENSION', `Unsupported funnel dimension: ${dimension}`);
  }
  const rows = Math.max(1, Math.min(MAX_ROWS, Number(limit) || MAX_ROWS));
  const show = Object.keys(SESSION_METRICS).join(', ');
  const grouping = dimension === 'total' ? 'TIMESERIES day' : `GROUP BY ${dimension}, day`;
  return [
    'FROM sessions',
    `SHOW ${show}`,
    "WHERE human_or_bot_session = 'human'",
    grouping,
    `SINCE ${since} UNTIL ${until}`,
    'ORDER BY day ASC',
    `LIMIT ${rows}`,
  ].join(' ');
}

// Values allowed inside a ShopifyQL string literal (see trafficQuality.isQuotableValue).
const QUOTABLE = /^[\p{L}\p{M}\p{N} .,()&-]{1,80}$/u;

function validWindow(since, until) {
  if (!DATE.test(String(since)) || !DATE.test(String(until))) {
    throw shopifyqlError('SHOPIFYQL_INVALID_WINDOW', 'since and until must be YYYY-MM-DD dates');
  }
  if (since > until) throw shopifyqlError('SHOPIFYQL_INVALID_WINDOW', 'since must not be after until');
}

/**
 * Daily human sessions with non-buying countries removed: the ShopifyQL side of
 * the qualified-sessions reconciliation (trafficQuality.reconcileQualified).
 * variant 'ne_chain' writes session_country != 'A' AND ...; 'not_in' writes
 * NOT session_country IN ('A', ...). Countries outside the quotable set are
 * refused, never escaped.
 */
function buildQualifiedSessionsQuery({ since, until, excludeCountries = [], variant = 'ne_chain' }) {
  validWindow(since, until);
  const countries = [...new Set(excludeCountries.map(String))];
  if (!countries.length) throw shopifyqlError('SHOPIFYQL_INVALID_FILTER', 'at least one excluded country is required');
  if (countries.length > 20) throw shopifyqlError('SHOPIFYQL_INVALID_FILTER', 'too many excluded countries');
  if (!countries.every((country) => QUOTABLE.test(country))) {
    throw shopifyqlError('SHOPIFYQL_INVALID_FILTER', 'an excluded country contains characters that are never interpolated');
  }
  const filter = variant === 'not_in'
    ? `NOT session_country IN (${countries.map((country) => `'${country}'`).join(', ')})`
    : countries.map((country) => `session_country != '${country}'`).join(' AND ');
  const show = Object.keys(SESSION_METRICS).join(', ');
  return [
    'FROM sessions',
    `SHOW ${show}`,
    `WHERE human_or_bot_session = 'human' AND ${filter}`,
    'TIMESERIES day',
    `SINCE ${since} UNTIL ${until}`,
    'ORDER BY day ASC',
    `LIMIT ${MAX_ROWS}`,
  ].join(' ');
}

// Product-level traffic. Shopify documents a products dataset with
// view/cart/checkout/purchase sessions per product, but its availability through
// shopifyqlQuery is not guaranteed for every API version and plan, so the
// funnel sync treats it as a capability that is probed and recorded
// (analytics.product_traffic), never assumed.
const PRODUCT_METRICS = Object.freeze({
  view_sessions: 'sessions',
  cart_sessions: 'cart_sessions',
  checkout_sessions: 'checkout_sessions',
  purchase_sessions: 'completed_sessions',
});

function buildProductTrafficQuery({ since, until, limit = MAX_ROWS }) {
  validWindow(since, until);
  const rows = Math.max(1, Math.min(MAX_ROWS, Number(limit) || MAX_ROWS));
  return [
    'FROM products',
    `SHOW ${Object.keys(PRODUCT_METRICS).join(', ')}`,
    'GROUP BY product_id, day',
    `SINCE ${since} UNTIL ${until}`,
    'ORDER BY day ASC',
    `LIMIT ${rows}`,
  ].join(' ');
}

/** Map product rows into funnel_daily_snapshots records (dimension 'product_id'). */
function productRowsToSnapshots(rows) {
  const out = [];
  for (const row of rows || []) {
    const day = toDay(row.day);
    const id = String(row.product_id ?? '').trim();
    if (!day || !/^\d{1,20}$/.test(id)) continue;
    const record = { day, dimension: 'product_id', dimension_value: id, visitors: null, bounces: null, pageviews: null, avg_session_seconds: null };
    for (const [metric, column] of Object.entries(PRODUCT_METRICS)) record[column] = toInt(row[metric]) ?? 0;
    out.push(record);
  }
  return out;
}

function parseErrorMessages(parseErrors) {
  return (Array.isArray(parseErrors) ? parseErrors : [])
    .map((item) => (typeof item === 'string' ? item : item?.message || JSON.stringify(item)))
    .map((item) => String(item).slice(0, 300))
    .slice(0, 5);
}

function classifyTransportError(error) {
  const messages = (error?.shopifyErrors || []).map((item) => String(item.message || '')).join(' | ');
  if (/access denied/i.test(messages) || error?.status === 403) {
    return shopifyqlError('SHOPIFYQL_ACCESS_DENIED',
      'Shopify denied ShopifyQL access. The app needs read_reports and Level 2 protected customer data approval.',
      { retryable: false, detail: messages.slice(0, 300) });
  }
  if (error?.status === 429 || /throttl/i.test(messages)) {
    return shopifyqlError('SHOPIFYQL_RATE_LIMITED', 'ShopifyQL rate limit reached; retry after the reset window.',
      { retryable: true });
  }
  return shopifyqlError(error?.code || 'SHOPIFYQL_REQUEST_FAILED', 'ShopifyQL request failed',
    { retryable: Boolean(error?.retryable), status: error?.status || null, detail: messages.slice(0, 300) });
}

// Rows arrive as objects keyed by column name; tolerate positional arrays.
function normalizeRows(tableData) {
  const columns = Array.isArray(tableData?.columns) ? tableData.columns : [];
  const names = columns.map((column) => String(column?.name || ''));
  let rows = tableData?.rows;
  if (typeof rows === 'string') {
    try { rows = JSON.parse(rows); } catch { rows = []; }
  }
  if (!Array.isArray(rows)) rows = [];
  return {
    columns: columns.map((column) => ({ name: String(column?.name || ''), dataType: String(column?.dataType || '') })),
    rows: rows.map((row) => (Array.isArray(row)
      ? Object.fromEntries(names.map((name, index) => [name, row[index]]))
      : (row && typeof row === 'object' ? row : {}))),
  };
}

async function runShopifyql(store, query, { graphql = shopifyGraphql } = {}) {
  let data;
  try {
    data = await graphql(store, SHOPIFYQL_DOCUMENT, { query });
  } catch (error) {
    throw classifyTransportError(error);
  }
  const result = data?.shopifyqlQuery;
  if (!result) {
    throw shopifyqlError('SHOPIFYQL_ACCESS_DENIED', 'Shopify returned no ShopifyQL result for this app.', { retryable: false });
  }
  const parseErrors = parseErrorMessages(result.parseErrors);
  if (parseErrors.length) {
    throw shopifyqlError('SHOPIFYQL_PARSE_ERROR', `ShopifyQL could not parse the query: ${parseErrors[0]}`,
      { retryable: false, parseErrors });
  }
  return normalizeRows(result.tableData);
}

const toInt = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : null;
};
const toFloat = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
function toDay(value) {
  const text = String(value || '').slice(0, 10);
  return DATE.test(text) ? text : null;
}

/** Map ShopifyQL rows into funnel_daily_snapshots shaped records. */
function sessionRowsToSnapshots(rows, dimension) {
  const out = [];
  for (const row of rows) {
    const day = toDay(row.day);
    if (!day) continue;
    let value = 'all';
    if (dimension !== 'total') {
      const raw = row[dimension];
      value = raw === null || raw === undefined || String(raw).trim() === '' ? '(not set)' : String(raw).trim().slice(0, 200);
    }
    const record = { day, dimension, dimension_value: value };
    for (const [metric, column] of Object.entries(SESSION_METRICS)) {
      record[column] = column === 'avg_session_seconds' ? toFloat(row[metric]) : toInt(row[metric]);
    }
    for (const required of ['sessions', 'cart_sessions', 'checkout_sessions', 'completed_sessions']) {
      if (record[required] === null) record[required] = 0;
    }
    out.push(record);
  }
  return out;
}

module.exports = {
  SHOPIFYQL_DOCUMENT,
  PRODUCT_METRICS,
  buildQualifiedSessionsQuery,
  buildProductTrafficQuery,
  productRowsToSnapshots,
  SESSION_METRICS,
  SESSION_DIMENSIONS,
  MAX_ROWS,
  buildSessionsQuery,
  runShopifyql,
  normalizeRows,
  sessionRowsToSnapshots,
  classifyTransportError,
};
