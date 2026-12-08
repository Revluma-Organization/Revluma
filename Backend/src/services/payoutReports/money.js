'use strict';

// Exact money arithmetic for payout reports.
//
// Every amount is held as a BigInt count of micro-units (10^-6 of the
// currency unit). Shopify sends money as decimal strings ("1234.5"); they are
// parsed digit by digit, never through a float, so a sum of ten thousand
// transactions is exact. An amount with more than six decimals, an exponent,
// or anything that is not a plain decimal is rejected, never rounded.

const SCALE = 6;
const UNIT = 10n ** BigInt(SCALE);
const DECIMAL = /^([+-])?(\d+)(?:\.(\d+))?$/;

// ISO 4217 minor units for the currencies whose exponent is not 2. Every
// other currency shows two decimals.
const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const THREE_DECIMAL = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

class MoneyError extends Error {
  constructor(message, value) {
    super(message);
    this.code = 'PAYOUT_REPORT_MONEY_INVALID';
    this.value = value;
  }
}

function parseMicros(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    // Numbers never come from Shopify (Decimal is a string); refuse them so a
    // float can never sneak into a total.
    throw new MoneyError('money must be a decimal string, not a number', value);
  }
  const text = String(value ?? '').trim();
  const match = DECIMAL.exec(text);
  if (!match) throw new MoneyError('not a decimal amount', text);
  const [, sign, whole, fraction = ''] = match;
  if (fraction.length > SCALE) {
    if (/[^0]/.test(fraction.slice(SCALE))) throw new MoneyError('more than six decimals', text);
  }
  const micros = BigInt(whole) * UNIT + BigInt((fraction.slice(0, SCALE) || '0').padEnd(SCALE, '0'));
  return sign === '-' ? -micros : micros;
}

/** Shopify MoneyV2 → { micros, currency }. Both fields are required. */
function parseMoneyV2(money, field) {
  if (!money || typeof money !== 'object') throw new MoneyError(`${field} is missing`, money);
  const currency = String(money.currencyCode || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new MoneyError(`${field} has no currency`, money);
  return { micros: parseMicros(money.amount), currency };
}

function currencyDecimals(currency) {
  const code = String(currency || '').toUpperCase();
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  return 2;
}

/** Exact decimal string with at least the currency's decimals ("-12.50"). */
function toDecimalString(micros, currency) {
  const decimals = currencyDecimals(currency);
  const negative = micros < 0n;
  const abs = negative ? -micros : micros;
  const whole = abs / UNIT;
  let fraction = (abs % UNIT).toString().padStart(SCALE, '0').replace(/0+$/, '');
  if (fraction.length < decimals) fraction = fraction.padEnd(decimals, '0');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/**
 * Display form. Shows the currency's decimals; an amount with more precision
 * than that (never seen from Shopify, but possible in principle) keeps its
 * extra digits instead of being rounded, so the document is never wrong.
 */
function formatAmount(micros, currency, lang = 'en') {
  const exact = toDecimalString(micros, currency);
  const negative = exact.startsWith('-');
  const [whole, fraction] = exact.replace('-', '').split('.');
  const group = lang === 'sv' ? '\u00a0' : ',';
  const point = lang === 'sv' ? ',' : '.';
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return `${negative ? '-' : ''}${grouped}${fraction ? point + fraction : ''}`;
}

function sum(values) {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}

module.exports = { SCALE, MoneyError, parseMicros, parseMoneyV2, currencyDecimals, toDecimalString, formatAmount, sum };
