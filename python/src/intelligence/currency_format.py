"""Money in the store's own currency, with that currency's sign.

$ for USD, ₦ for NGN, € for EUR, £ for GBP, CA$ for CAD: Revluma never
assumes dollars. Mirrors Backend/src/utils/currencyFormat.js and
Frontend/Dashboard/src/lib/currency.ts (same table, same rules).

The table is static (generated from CLDR, en-US): the en-US symbol when it
is not the ISO code, otherwise the narrow local symbol unless that is a bare
$ or £ (which would read as US dollars or pounds). Codes not in the table are
shown as the ISO code ("KES 1,250.00").
"""

from __future__ import annotations

import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

CURRENCY_SYMBOLS: dict[str, str] = {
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
}

# ISO 4217 minor units other than 2.
ZERO_DECIMAL = frozenset({"BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG",
                          "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"})
THREE_DECIMAL = frozenset({"BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"})

_ISO = re.compile(r"^[A-Z]{3}$")


def normalize_currency(currency: Any) -> str | None:
    code = str(currency).strip().upper() if isinstance(currency, str) else ""
    return code if _ISO.match(code) else None


def currency_symbol(currency: Any) -> str | None:
    """The sign shown for an ISO 4217 code (the code itself when it has none)."""
    code = normalize_currency(currency)
    return CURRENCY_SYMBOLS.get(code, code) if code else None


def currency_fraction_digits(currency: Any) -> int:
    code = normalize_currency(currency)
    if code in ZERO_DECIMAL:
        return 0
    if code in THREE_DECIMAL:
        return 3
    return 2


def format_money(value: Any, currency: Any, places: int | None = None) -> str | None:
    """"₦12,500.00", "$642.30", "-€3.10", "KES 1,250.00"; None when either part is missing."""
    code = normalize_currency(currency)
    if code is None or value is None or isinstance(value, bool):
        return None
    try:
        amount = Decimal(str(value).replace(",", ""))
    except (InvalidOperation, ValueError):
        return None
    if not amount.is_finite():
        return None
    digits = currency_fraction_digits(code) if places is None else places
    quantum = Decimal(1).scaleb(-digits)
    rounded = abs(amount).quantize(quantum, rounding=ROUND_HALF_UP)
    text = f"{rounded:,.{digits}f}"
    symbol = currency_symbol(code) or code
    space = " " if re.search(r"[^\W\d_.]$|\.$", symbol) else ""
    sign = "-" if amount < 0 and rounded != 0 else ""
    return f"{sign}{symbol}{space}{text}"


def money_or_amount(value: Any, currency: Any, places: int = 2) -> str:
    """The signed store-currency amount, or the bare number when the currency
    is unknown (shown without a sign rather than as dollars)."""
    formatted = format_money(value, currency, places=places)
    if formatted is not None:
        return formatted
    try:
        return f"{float(value):,.{places}f}"
    except (TypeError, ValueError):
        return "unknown"
