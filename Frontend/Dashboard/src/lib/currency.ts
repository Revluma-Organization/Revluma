/**
 * Money in the store's own currency, with that currency's sign:
 * $ for USD, ₦ for NGN, € for EUR, £ for GBP, CA$ for CAD. Revluma never
 * assumes dollars. Mirrors Backend/src/utils/currencyFormat.js and
 * python/src/intelligence/currency_format.py (same table, same rules).
 *
 * The table is static so the sign never depends on the browser's ICU data
 * (en-US Intl prints "NGN 1,000.00", not "₦1,000.00"). Generated from CLDR
 * (en-US): the en-US symbol when it is not the ISO code, otherwise the narrow
 * local symbol unless that is a bare $ or £ (which would read as US dollars
 * or pounds). Codes not in the table are shown as the ISO code
 * ("KES 1,250.00").
 */

export const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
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
const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

export function normalizeCurrency(currency: unknown): string | null {
  const code = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** The sign shown for an ISO 4217 code (the code itself when it has none); null when invalid. */
export function currencySymbol(currency: unknown): string | null {
  const code = normalizeCurrency(currency);
  return code ? CURRENCY_SYMBOLS[code] ?? code : null;
}

export function currencyFractionDigits(currency: unknown): number {
  const code = normalizeCurrency(currency);
  if (code && ZERO_DECIMAL.has(code)) return 0;
  if (code && THREE_DECIMAL.has(code)) return 3;
  return 2;
}

export interface CurrencyFormatOptions {
  /** Fixed decimals (both min and max). Default: the currency's own. */
  fractionDigits?: number;
  /** Bounds instead of fixed decimals, e.g. { min: 0, max: 2 } for "₦12,500" / "₦12.50". */
  minFractionDigits?: number;
  maxFractionDigits?: number;
  /** Compact notation ("₦42.5K", "$1.2M"). */
  compact?: boolean;
}

/**
 * "₦12,500.00", "$642.30", "-€3.10", "KES 1,250.00". Returns null for a
 * non-finite value or a missing/invalid currency (never guesses USD).
 */
export function formatCurrency(value: number | string | null | undefined, currency: unknown, options: CurrencyFormatOptions = {}): string | null {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  const code = normalizeCurrency(currency);
  if (typeof number !== "number" || !Number.isFinite(number) || !code) return null;
  const own = currencyFractionDigits(code);
  const max = options.fractionDigits ?? options.maxFractionDigits ?? (options.compact ? 1 : own);
  const min = options.fractionDigits ?? options.minFractionDigits ?? (options.compact ? 0 : Math.min(own, max));
  const amount = Math.abs(number).toLocaleString("en-US", {
    minimumFractionDigits: Math.min(min, max),
    maximumFractionDigits: max,
    ...(options.compact ? { notation: "compact" as const } : {}),
  });
  const symbol = currencySymbol(code) ?? code;
  const sign = number < 0 && /[1-9]/.test(amount) ? "-" : "";
  return `${sign}${symbol}${/[\p{L}.]$/u.test(symbol) ? " " : ""}${amount}`;
}
