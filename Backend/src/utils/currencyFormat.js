'use strict';

/**
 * Money is shown in the store's own currency with that currency's sign:
 * $ for USD, ₦ for NGN, € for EUR, £ for GBP, CA$ for CAD. Revluma never
 * assumes dollars. The same table and rules live in
 * Frontend/Dashboard/src/lib/currency.ts and
 * python/src/intelligence/currency_format.py (parity-tested).
 *
 * The table is static so the sign never depends on the runtime's ICU data.
 * It was generated from CLDR (en-US): the en-US symbol when it is not the
 * ISO code (USD $, EUR €, CAD CA$, INR ₹), otherwise the narrow local symbol
 * (NGN ₦, GHS GH₵, ZAR R) unless that is a bare $ or £, which would read as
 * US dollars or pounds. Codes not in the table are shown as the ISO code
 * ("KES 1,250.00", "SGD 40.00").
 */

const CURRENCY_SYMBOLS = Object.freeze({
  "AFN": "؋", "AMD": "֏", "AOA": "Kz", "AUD": "A$", "AZN": "₼", "BAM": "KM",
  "BDT": "৳", "BOB": "Bs", "BRL": "R$", "BWP": "P", "CAD": "CA$", "CNY": "CN¥",
  "CRC": "₡", "CZK": "Kč", "DKK": "kr", "EGP": "E£", "EUR": "€", "GBP": "£",
  "GEL": "₾", "GHS": "GH₵", "GNF": "FG", "GTQ": "Q", "HKD": "HK$", "HNL": "L",
  "HRK": "kn", "HUF": "Ft", "IDR": "Rp", "ILS": "₪", "INR": "₹", "ISK": "kr",
  "JPY": "¥", "KGS": "⃀", "KHR": "៛", "KMF": "CF", "KPW": "₩", "KRW": "₩",
  "KZT": "₸", "LAK": "₭", "LBP": "L£", "LKR": "Rs", "MGA": "Ar", "MMK": "K",
  "MNT": "₮", "MUR": "Rs", "MXN": "MX$", "MYR": "RM", "NGN": "₦", "NIO": "C$",
  "NOK": "kr", "NPR": "Rs", "NZD": "NZ$", "PHP": "₱", "PKR": "Rs", "PLN": "zł",
  "PYG": "₲", "RON": "lei", "RUB": "₽", "RWF": "RF", "SEK": "kr", "STN": "Db",
  "THB": "฿", "TOP": "T$", "TRY": "₺", "TWD": "NT$", "UAH": "₴", "USD": "$",
  "VND": "₫", "XAF": "FCFA", "XCD": "EC$", "XCG": "Cg.", "XOF": "F CFA",
  "XPF": "CFPF", "ZAR": "R", "ZMW": "ZK",
});

// ISO 4217 minor units other than 2.
const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const THREE_DECIMAL = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

function normalizeCurrency(currency) {
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** The sign shown for an ISO 4217 code (the code itself when it has none); null when invalid. */
function currencySymbol(currency) {
  const code = normalizeCurrency(currency);
  return code ? CURRENCY_SYMBOLS[code] || code : null;
}

function currencyFractionDigits(currency) {
  const code = normalizeCurrency(currency);
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  return 2;
}

/**
 * "₦12,500.00", "$642.30", "-€3.10", "KES 1,250.00". Returns null for a
 * non-finite value or a missing/invalid currency (never guesses USD).
 * `fractionDigits` fixes the decimals; by default the currency's own.
 */
function formatMoney(value, currency, { fractionDigits } = {}) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  const code = normalizeCurrency(currency);
  if (typeof number !== 'number' || !Number.isFinite(number) || !code) return null;
  const digits = Number.isInteger(fractionDigits) ? fractionDigits : currencyFractionDigits(code);
  const amount = Math.abs(number).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const symbol = currencySymbol(code);
  const sign = number < 0 && /[1-9]/.test(amount) ? '-' : '';
  return `${sign}${symbol}${/[\p{L}.]$/u.test(symbol) ? ' ' : ''}${amount}`;
}

module.exports = { CURRENCY_SYMBOLS, currencySymbol, currencyFractionDigits, formatMoney, normalizeCurrency };
