#!/usr/bin/env python3
"""Turn a Shopify Payments transactions CSV export into a PDF payout report
with the merchant's own company details in the header of every page.

Done-for-you service, run by hand. Nothing is uploaded anywhere.

    python3 payout_report.py \
        --company clients/acme/company.json \
        --transactions clients/acme/payment_transactions_export.csv \
        --from 2026-11-23 --to 2026-11-29 \
        --lang sv \
        --out out/acme-2026-11-23_2026-11-29.pdf

Input: Shopify admin > Finance > Payouts > View transactions > Export
("Items by date", CSV). Columns used: Transaction Date, Type, Order,
Payout Status, Payout Date, Payout ID, Amount, Fee, Net, Currency and,
when Shopify includes it for the region, VAT.

The report never says it was issued by Shopify and never uses Shopify's
logo. It says what it was prepared from, and every payout ID and amount
can be matched in Shopify admin and on the bank statement.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import sys
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import (
    Image,
    KeepTogether,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

INK = colors.HexColor("#0C0A1D")
MUTED = colors.HexColor("#5B5870")
LINE = colors.HexColor("#DAD8E3")
AMBER = colors.HexColor("#F2C46D")
AMBER_WASH = colors.HexColor("#FFF8EB")
WASH = colors.HexColor("#F4F3F8")
ACCENT = colors.HexColor("#2B13CF")
WARN = colors.HexColor("#B42318")

ZERO = Decimal("0")
MONTHS = {
    "en": ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December"],
    "sv": ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober",
           "november", "december"],
}

# --------------------------------------------------------------------- labels

LABELS = {
    "en": {
        "title": "Payout report",
        "subtitle": "Shopify Payments",
        "org": "Company reg. no.",
        "vat": "VAT no.",
        "period": "Period (payout date)",
        "currency": "Currency",
        "report_no": "Report no.",
        "generated": "Prepared",
        "summary": "Summary",
        "charges": "Charges",
        "refunds": "Refunds",
        "other": "Adjustments and other",
        "other_short": "Adjustments",
        "charges_short": "Charges",
        "refunds_short": "Refunds",
        "net_short": "Net",
        "fees": "Fees",
        "vat_fees": "VAT on fees",
        "vat_short": "VAT on fee",
        "vat_note": ("VAT on fees is the VAT Shopify charged on its own fees, exactly as in the export. "
                     "It is not VAT on sales; VAT on sales is in Shopify's sales and tax reports."),
        "method": "Method",
        "customer_paid": "Customer paid",
        "payout_total": "Payout total",
        "payout_head": "Payout {date} &middot; ID {id} &middot; {n} transactions &middot; net paid out {net} {ccy}",
        "after_title": "Paid out after this period",
        "after_body": ("Sales and refunds dated {first} to {last} that Shopify paid out after {end}. They are not "
                       "in the totals above; each payout appears in full in the report for the month it is "
                       "paid out. Only transactions dated on or before {end} are counted here. Listed for "
                       "month-end reconciliation."),
        "after_detail": "Paid out after this period (transactions dated on or before {end})",
        "after_total": "Total dated in period",
        "after_head": "Payout {date} &middot; ID {id} &middot; {n} transactions dated on or before {end} &middot; net {net} {ccy}",
        "net": "Net paid out",
        "payouts": "Payouts",
        "payout_date": "Payout date",
        "payout_id": "Payout ID",
        "status": "Status",
        "count": "Txns",
        "total": "Total",
        "detail": "Transactions",
        "txn_date": "Date",
        "type": "Type",
        "order": "Order",
        "amount": "Amount",
        "fee": "Fee",
        "checks": "Reconciliation checks",
        "check_rows": "Every row: Amount minus Fee equals Net",
        "check_pending": "Pending transactions (not yet in a payout) left out",
        "check_ccy": "One currency in the period",
        "check_complete": "Every payout in this report fully covered by the export",
        "check_left_out": "Payouts left out (not fully in the export)",
        "left_out_title": "Not included in this report",
        "left_out_one": ("One payout dated in this period is not included: {items}. The source export "
                         "starts {first} and ends {last}, so it does not hold every transaction in this "
                         "payout, and its total cannot be confirmed from it. The payout and its amount can "
                         "be looked up by ID in Shopify admin (Finance &gt; Payouts)."),
        "left_out_many": ("{n} payouts dated in this period are not included: {items}. The source export "
                          "starts {first} and ends {last}, so it does not hold every transaction in these "
                          "payouts, and their totals cannot be confirmed from it. Each payout and its amount "
                          "can be looked up by ID in Shopify admin (Finance &gt; Payouts)."),
        "note": "Note",
        "check_ids": "Payout IDs intact",
        "draft": "DRAFT - NOT FOR ACCOUNTING",
        "ok": "OK",
        "fail": "Check",
        "no_rows": "No payouts in this period.",
        "source": "Prepared from the Shopify Payments transactions export",
        "source_hash": "SHA-256 of source file",
        "prepared_by": "Prepared by",
        "not_issued": "This report is not issued by Shopify. Payout IDs and amounts can be "
        "verified in Shopify admin (Finance > Payouts) and on the bank statement.",
        "page": "Page",
        "of": "of",
        "pending": "pending",
    },
    "sv": {
        "title": "Utbetalningsrapport",
        "subtitle": "Shopify Payments",
        "org": "Org.nr",
        "vat": "Momsreg.nr",
        "period": "Period (utbetalningsdatum)",
        "currency": "Valuta",
        "report_no": "Rapportnr",
        "generated": "Upprättad",
        "summary": "Sammanställning",
        "charges": "Debiteringar",
        "refunds": "Återbetalningar",
        "other": "Justeringar och övrigt",
        "other_short": "Justeringar",
        "charges_short": "Debiterat",
        "refunds_short": "Återbetalt",
        "net_short": "Netto",
        "fees": "Avgifter",
        "vat_fees": "Moms på avgifter",
        "vat_short": "Moms på avgift",
        "net": "Utbetalt netto",
        "payouts": "Utbetalningar",
        "payout_date": "Utbet.datum",
        "payout_id": "Utbetalnings-ID",
        "status": "Status",
        "count": "Antal",
        "total": "Summa",
        "detail": "Transaktioner",
        "txn_date": "Datum",
        "type": "Typ",
        "order": "Order",
        "amount": "Belopp",
        "fee": "Avgift",
        "checks": "Avstämning",
        "check_rows": "Varje rad: Belopp minus Avgift är lika med Netto",
        "check_pending": "Väntande transaktioner (ännu inte utbetalda) ej medräknade",
        "check_ccy": "En valuta under perioden",
        "check_complete": "Varje utbetalning i rapporten helt täckt av exporten",
        "check_left_out": "Utbetalningar ej medräknade (inte helt i exporten)",
        "left_out_title": "Ingår inte i rapporten",
        "left_out_one": ("En utbetalning daterad under perioden ingår inte: {items}. Källexporten "
                         "börjar {first} och slutar {last}, så den innehåller inte alla transaktioner i "
                         "utbetalningen och dess belopp kan inte bekräftas från den. Utbetalningen och dess "
                         "belopp finns under sitt ID i Shopify admin (Finance &gt; Payouts)."),
        "left_out_many": ("{n} utbetalningar daterade under perioden ingår inte: {items}. Källexporten "
                          "börjar {first} och slutar {last}, så den innehåller inte alla transaktioner i "
                          "dessa utbetalningar och deras belopp kan inte bekräftas från den. Varje utbetalning "
                          "och dess belopp finns under sitt ID i Shopify admin (Finance &gt; Payouts)."),
        "note": "Notera",
        "check_ids": "Utbetalnings-ID intakta",
        "vat_note": ("Moms på avgifter är den moms Shopify debiterat på sina egna avgifter, exakt som i exporten. "
                     "Det är inte moms på försäljning; den finns i Shopifys försäljnings- och momsrapporter."),
        "method": "Betalsätt",
        "customer_paid": "Kunden betalade",
        "payout_total": "Summa utbetalning",
        "payout_head": "Utbetalning {date} &middot; ID {id} &middot; {n} transaktioner &middot; netto utbetalt {net} {ccy}",
        "after_title": "Utbetalt efter perioden",
        "after_body": ("Försäljning och återbetalningar daterade {first} till {last} som Shopify betalade ut efter "
                       "{end}. De ingår inte i summorna ovan; varje utbetalning redovisas i sin helhet i rapporten "
                       "för den månad den betalas ut. Endast transaktioner daterade till och med {end} räknas här. "
                       "Redovisas för avstämning vid månadsskiftet."),
        "after_detail": "Utbetalt efter perioden (transaktioner daterade till och med {end})",
        "after_total": "Summa daterat i perioden",
        "after_head": "Utbetalning {date} &middot; ID {id} &middot; {n} transaktioner daterade till och med {end} &middot; netto {net} {ccy}",
        "draft": "UTKAST - EJ FÖR BOKFÖRING",
        "ok": "OK",
        "fail": "Kontrollera",
        "no_rows": "Inga utbetalningar under perioden.",
        "source": "Upprättad från Shopify Payments transaktionsexport",
        "source_hash": "SHA-256 för källfilen",
        "prepared_by": "Upprättad av",
        "not_issued": "Rapporten är inte utfärdad av Shopify. Utbetalnings-ID och belopp kan "
        "kontrolleras i Shopify admin (Finance > Payouts) och på kontoutdraget.",
        "page": "Sida",
        "of": "av",
        "pending": "väntande",
    },
}

# ----------------------------------------------------------------------- data


@dataclass
class Txn:
    when: datetime
    type: str
    order: str
    payout_status: str
    payout_date: date | None
    payout_id: str
    amount: Decimal
    fee: Decimal
    net: Decimal
    vat: Decimal | None
    currency: str
    method: str = ""
    presentment_amount: Decimal | None = None
    presentment_currency: str = ""


@dataclass
class Payout:
    payout_id: str
    payout_date: date | None
    status: str
    currency: str
    txns: list[Txn] = field(default_factory=list)

    def _sum(self, attr: str, types: set[str] | None = None, exclude: set[str] | None = None) -> Decimal:
        total = ZERO
        for t in self.txns:
            if types is not None and t.type not in types:
                continue
            if exclude is not None and t.type in exclude:
                continue
            total += getattr(t, attr)
        return total

    @property
    def charges(self) -> Decimal:
        return self._sum("amount", {"charge"})

    @property
    def refunds(self) -> Decimal:
        return self._sum("amount", {"refund"})

    @property
    def other(self) -> Decimal:
        return self._sum("amount", exclude={"charge", "refund"})

    @property
    def fees(self) -> Decimal:
        return self._sum("fee")

    @property
    def vat(self) -> Decimal | None:
        vals = [t.vat for t in self.txns if t.vat is not None]
        return sum(vals, ZERO) if vals else None

    @property
    def net(self) -> Decimal:
        return self._sum("net")


def _money(raw: str | None) -> Decimal:
    s = (raw or "").strip().replace("\u00a0", "").replace(" ", "")
    if not s:
        return ZERO
    # Shopify exports use "." for decimals; tolerate "1,234.56" and "1234,56".
    if "," in s and "." in s:
        s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        return Decimal(s)
    except InvalidOperation as exc:
        raise ValueError(f"not a number: {raw!r}") from exc


def _dt(raw: str) -> datetime:
    raw = raw.strip()
    for fmt in ("%Y-%m-%d %H:%M:%S %z", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d"):
        try:
            return datetime.strptime(raw, fmt)
        except ValueError:
            continue
    raise ValueError(f"unrecognised date: {raw!r}")


def _d(raw: str | None) -> date | None:
    raw = (raw or "").strip()
    return _dt(raw[:10]).date() if raw else None


def _col(row: dict[str, str], *names: str) -> str | None:
    lower = {k.strip().lower(): v for k, v in row.items() if k}
    for n in names:
        if n.lower() in lower:
            return lower[n.lower()]
    return None


EXCEL_NUMBER = re.compile(r"^\d+(?:[.,]\d+)?E\+\d+$", re.IGNORECASE)


def _delimiter(path: Path) -> str:
    """Shopify writes commas; Excel in Swedish (and many EU) locales re-saves
    with semicolons. Pick whichever splits the header into more columns."""
    with path.open(newline="", encoding="utf-8-sig") as fh:
        head = fh.readline()
    return max((",", ";", "\t"), key=head.count)


def damaged_ids(txns: list["Txn"]) -> list[str]:
    """Payout IDs Excel turned into scientific notation (1,67381E+11). The
    original digits are gone, so they cannot be matched in Shopify."""
    return sorted({t.payout_id for t in txns if EXCEL_NUMBER.match(t.payout_id)})


CARD_BRANDS = {"master": "Mastercard", "mastercard": "Mastercard", "visa": "Visa",
               "american_express": "American Express", "amex": "American Express", "maestro": "Maestro",
               "discover": "Discover", "jcb": "JCB", "diners_club": "Diners Club", "unionpay": "UnionPay"}
METHODS = {"card": "Card", "klarna": "Klarna", "swish": "Swish", "paypal": "PayPal", "apple_pay": "Apple Pay",
           "google_pay": "Google Pay", "shop_pay": "Shop Pay", "ideal": "iDEAL", "bancontact": "Bancontact",
           "mobilepay": "MobilePay", "vipps": "Vipps"}


def _method(name: str | None, brand: str | None) -> str:
    """Payment method as the export states it; for cards, the card brand when Shopify knows it."""
    name = (name or "").strip().lower()
    brand = (brand or "").strip().lower()
    if name == "card" and brand and brand != "unknown":
        return CARD_BRANDS.get(brand, brand.replace("_", " ").title())
    return METHODS.get(name, name.replace("_", " ").title())


def paid_after(txns: list[Txn], start: date, end: date) -> list["Payout"]:
    """Transactions dated in the period that Shopify paid out after it (or has not paid out yet).

    Only rows dated on or before `end` are counted, so a later payout that also holds sales from
    after the period shows just the part that belongs to this period."""
    groups: "OrderedDict[str, Payout]" = OrderedDict()
    for t in sorted(txns, key=lambda t: (t.payout_date or date.max, t.payout_id, t.when)):
        d = t.when.date()
        if not (start <= d <= end) or (t.payout_date is not None and t.payout_date <= end):
            continue
        key = t.payout_id or "pending"
        p = groups.get(key)
        if p is None:
            p = groups[key] = Payout(payout_id=t.payout_id or "", payout_date=t.payout_date,
                                     status=t.payout_status or "pending", currency=t.currency)
        p.txns.append(t)
    return list(groups.values())


def load_transactions(path: Path) -> list[Txn]:
    with path.open(newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh, delimiter=_delimiter(path))
        headers = {h.strip().lower() for h in (reader.fieldnames or [])}
        required = {"transaction date", "type", "amount", "fee", "net", "currency"}
        missing = required - headers
        if missing:
            raise SystemExit(
                f"{path.name} does not look like a Shopify Payments transactions export; "
                f"missing columns: {', '.join(sorted(missing))}"
            )
        has_vat = "vat" in headers
        out: list[Txn] = []
        for i, row in enumerate(reader, start=2):
            try:
                out.append(
                    Txn(
                        when=_dt(_col(row, "Transaction Date") or ""),
                        type=(_col(row, "Type") or "").strip().lower(),
                        order=(_col(row, "Order") or "").strip(),
                        payout_status=(_col(row, "Payout Status") or "").strip().lower(),
                        payout_date=_d(_col(row, "Payout Date")),
                        payout_id=(_col(row, "Payout ID") or "").strip(),
                        amount=_money(_col(row, "Amount")),
                        fee=_money(_col(row, "Fee")),
                        net=_money(_col(row, "Net")),
                        vat=_money(_col(row, "VAT")) if has_vat else None,
                        currency=(_col(row, "Currency") or "").strip().upper(),
                        method=_method(_col(row, "Payment Method Name"), _col(row, "Card Brand")),
                        presentment_amount=(_money(_col(row, "Presentment Amount"))
                                            if (_col(row, "Presentment Amount") or "").strip() else None),
                        presentment_currency=(_col(row, "Presentment Currency") or "").strip().upper(),
                    )
                )
            except ValueError as exc:
                raise SystemExit(f"{path.name} line {i}: {exc}") from exc
    return out


def group_payouts(txns: list[Txn], start: date, end: date, include_pending: bool) -> list[Payout]:
    groups: "OrderedDict[str, Payout]" = OrderedDict()
    for t in sorted(txns, key=lambda t: (t.payout_date or date.max, t.payout_id, t.when)):
        if not t.payout_id and not include_pending:
            continue
        if t.payout_date is None or not (start <= t.payout_date <= end):
            continue
        key = t.payout_id or f"pending-{t.payout_date}"
        p = groups.get(key)
        if p is None:
            p = groups[key] = Payout(
                payout_id=t.payout_id or "",
                payout_date=t.payout_date,
                status=t.payout_status or ("pending" if not t.payout_id else ""),
                currency=t.currency,
            )
        p.txns.append(t)
    return list(groups.values())


# ----------------------------------------------------------------- formatting


# Shopify Payments pays out on a schedule (daily or weekly), a few business
# days after the sale. A payout can therefore hold sales from up to about two
# weeks before its date. If the export starts later than that, or ends before
# the payout's sales could all have happened, the payout may be missing rows
# and its total will not match the bank statement.
PAYOUT_LOOKBACK = timedelta(days=14)
PAYOUT_MIN_LAG = timedelta(days=2)


def possibly_incomplete(payouts: list[Payout], txns: list[Txn]) -> list[Payout]:
    if not txns:
        return []
    first = min(t.when.date() for t in txns)
    last = max(t.when.date() for t in txns)
    return [p for p in payouts if p.payout_date and (
        p.payout_date - PAYOUT_LOOKBACK < first or p.payout_date - PAYOUT_MIN_LAG > last)]


def fmt(v: Decimal | None, lang: str) -> str:
    if v is None:
        return ""
    q = v.quantize(Decimal("0.01"))
    s = f"{abs(q):,.2f}"
    if lang == "sv":
        s = s.replace(",", "\u00a0").replace(".", ",")
    return ("-" if q < 0 else "") + s


def fdate(d: date | None) -> str:
    return d.isoformat() if d else ""


# ---------------------------------------------------------------------- build


def build(args: argparse.Namespace) -> Path:
    company = json.loads(Path(args.company).read_text(encoding="utf-8"))
    for key in ("legal_name",):
        if not company.get(key):
            raise SystemExit(f"company file needs '{key}'")
    if not company.get("org_number") and not company.get("vat_number"):
        raise SystemExit("company file needs 'org_number' and/or 'vat_number'")

    L = LABELS[args.lang]
    src = Path(args.transactions)
    src_hash = hashlib.sha256(src.read_bytes()).hexdigest()
    start = date.fromisoformat(args.date_from)
    end = date.fromisoformat(args.date_to)
    if end < start:
        raise SystemExit("--to is before --from")

    txns = load_transactions(src)
    bad_ids = damaged_ids(txns)
    if bad_ids and not args.draft:
        raise SystemExit(
            f"{src.name}: {len(bad_ids)} payout ID(s) were damaged by Excel ({', '.join(bad_ids[:3])}...). "
            "The digits are lost and cannot be matched in Shopify. Ask the merchant to send the export "
            "exactly as Shopify downloads it, without opening and saving it in Excel. "
            "(--draft makes a review copy marked DRAFT.)")
    payouts = group_payouts(txns, start, end, args.include_pending)
    # A payout only partly inside the export would show a total that does not
    # match the bank. Leave it out of the figures and say so on the report.
    partial = possibly_incomplete(payouts, txns)
    payouts = [p for p in payouts if p not in partial]
    first_txn = min((t.when.date() for t in txns), default=None)
    last_txn = max((t.when.date() for t in txns), default=None)
    for p in partial:
        print(f"note: payout {p.payout_date} ({p.payout_id}) left out: the export covers "
              f"{first_txn} to {last_txn}, not all of its transactions", file=sys.stderr)
    currencies = sorted({t.currency for p in payouts for t in p.txns}) or [company.get("currency", "")]
    has_vat = any(p.vat is not None for p in payouts)

    month_name = ""
    if start.day == 1 and end.month == start.month and end.year == start.year and (end + timedelta(days=1)).day == 1:
        month_name = f"{MONTHS[args.lang][start.month - 1]} {start.year}"
    report_no = args.report_no or f"{company.get('report_prefix', 'PR')}-{start:%Y%m%d}-{end:%Y%m%d}"
    prepared_on = date.today().isoformat()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)

    styles = {
        "h1": ParagraphStyle("h1", fontName="Helvetica-Bold", fontSize=17, leading=21, textColor=INK),
        "h2": ParagraphStyle("h2", fontName="Helvetica-Bold", fontSize=11, leading=14, textColor=INK, spaceBefore=6, spaceAfter=5),
        "body": ParagraphStyle("body", fontName="Helvetica", fontSize=8.5, leading=11.5, textColor=INK),
        "muted": ParagraphStyle("muted", fontName="Helvetica", fontSize=7.5, leading=10, textColor=MUTED),
        "kv_k": ParagraphStyle("kv_k", fontName="Helvetica", fontSize=7.5, leading=10, textColor=MUTED),
        "kv_v": ParagraphStyle("kv_v", fontName="Helvetica-Bold", fontSize=8.5, leading=11, textColor=INK),
        "h2keep": ParagraphStyle("h2keep", fontName="Helvetica-Bold", fontSize=11, leading=14, textColor=INK,
                                 spaceBefore=6, spaceAfter=5, keepWithNext=1),
        "phead": ParagraphStyle("phead", fontName="Helvetica-Bold", fontSize=8.2, leading=11, textColor=INK,
                                spaceAfter=2, keepWithNext=1),
        "big": ParagraphStyle("big", fontName="Helvetica-Bold", fontSize=12.5, leading=15, textColor=INK),
    }

    def P(text: str, style: str = "body") -> Paragraph:
        return Paragraph(text, styles[style])

    def esc(s: str) -> str:
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    # ---------------------------------------------------------- first-page header
    left = [P(esc(company["legal_name"]), "h1")]
    id_bits = []
    if company.get("org_number"):
        id_bits.append(f"{L['org']}: <b>{esc(company['org_number'])}</b>")
    if company.get("vat_number"):
        id_bits.append(f"{L['vat']}: <b>{esc(company['vat_number'])}</b>")
    left.append(P("&nbsp;&nbsp;&nbsp;".join(id_bits)))
    addr = [esc(x) for x in company.get("address", []) if x]
    contact = [esc(x) for x in (company.get("store_url"), company.get("email")) if x]
    if addr:
        left.append(P(", ".join(addr), "muted"))
    if contact:
        left.append(P(" &middot; ".join(contact), "muted"))

    right_rows = [
        [P(L["title"], "big")],
        [P(L["subtitle"], "muted")],
        [Spacer(1, 4)],
        [P(f"{L['period']}<br/><b>{month_name + '<br/>' if month_name else ''}{start.isoformat()} &ndash; {end.isoformat()}</b>", "kv_k")],
        [P(f"{L['currency']}: <b>{', '.join(currencies)}</b>", "kv_k")],
        [P(f"{L['report_no']}: <b>{esc(report_no)}</b>", "kv_k")],
        [P(f"{L['generated']}: <b>{prepared_on}</b>", "kv_k")],
    ]
    right = Table(right_rows, colWidths=[62 * mm])
    right.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                               ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 1)]))

    left_cell: list = []
    logo = company.get("logo")
    if logo:
        lp = (Path(args.company).parent / logo) if not Path(logo).is_absolute() else Path(logo)
        if lp.exists():
            img = Image(str(lp))
            ratio = img.imageWidth / float(img.imageHeight)
            img.drawHeight = 12 * mm
            img.drawWidth = min(45 * mm, 12 * mm * ratio)
            img.hAlign = "LEFT"
            left_cell += [img, Spacer(1, 3)]
    left_cell += left

    head = Table([[left_cell, right]], colWidths=[None, 62 * mm])
    head.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("LINEBELOW", (0, 0), (-1, 0), 1.2, INK),
        ("BOTTOMPADDING", (0, 0), (-1, 0), 8),
    ]))

    story: list = [head, Spacer(1, 9)]

    # ---------------------------------------------------------------- summary
    tot = {
        "charges": sum((p.charges for p in payouts), ZERO),
        "refunds": sum((p.refunds for p in payouts), ZERO),
        "other": sum((p.other for p in payouts), ZERO),
        "fees": sum((p.fees for p in payouts), ZERO),
        "net": sum((p.net for p in payouts), ZERO),
    }
    vat_total = sum((p.vat for p in payouts if p.vat is not None), ZERO) if has_vat else None
    multi_ccy = len(currencies) > 1

    story.append(P(L["summary"], "h2"))
    cells = [("charges", tot["charges"]), ("refunds", tot["refunds"]), ("other", tot["other"]),
             ("fees", -tot["fees"])]
    if has_vat:
        cells.append(("vat_fees", vat_total))
    cells.append(("net", tot["net"]))
    sum_row_k = [P(L[k] + (f" ({currencies[0]})" if k == "net" and not multi_ccy else ""), "kv_k") for k, _ in cells]
    sum_row_v = [
        P("&mdash;" if multi_ccy else fmt(v, args.lang),
          "big" if k == "net" else "kv_v")
        for k, v in cells
    ]
    summary = Table([sum_row_k, sum_row_v])
    summary.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), WASH),
        ("BACKGROUND", (-1, 0), (-1, -1), colors.white),
        ("BOX", (0, 0), (-1, -1), 0.6, LINE),
        ("BOX", (-1, 0), (-1, -1), 1.2, ACCENT),
        ("LINEBEFORE", (1, 0), (-1, -1), 0.6, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    story += [summary]
    if multi_ccy:
        story.append(P(f"More than one currency ({', '.join(currencies)}); totals are shown per payout only.", "muted"))
    if partial:
        items = "; ".join(f"{fdate(p.payout_date)} (ID {esc(p.payout_id or L['pending'])})" for p in partial)
        body = L["left_out_one" if len(partial) == 1 else "left_out_many"].format(n=len(partial), items=items, first=fdate(first_txn), last=fdate(last_txn))
        nb = Table([[P(f"<b>{L['left_out_title']}</b><br/>{body}", "body")]])
        nb.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.8, AMBER), ("BACKGROUND", (0, 0), (-1, -1), AMBER_WASH),
                                ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                                ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7)]))
        story += [Spacer(1, 6), nb]
    story.append(Spacer(1, 10))

    # ---------------------------------------------------------------- payouts
    story.append(P(L["payouts"], "h2"))
    if not payouts:
        story.append(P(L["no_rows"]))
    else:
        hdr = [L["payout_date"], L["payout_id"], L["count"], L["charges_short"], L["refunds_short"], L["other_short"], L["fees"]]
        if has_vat:
            hdr.append(L["vat_fees"])
        hdr.append(L["net"])
        rows = [hdr]
        for p in payouts:
            r = [fdate(p.payout_date), p.payout_id or L["pending"], str(len(p.txns)), fmt(p.charges, args.lang),
                 fmt(p.refunds, args.lang), fmt(p.other, args.lang), fmt(-p.fees, args.lang)]
            if has_vat:
                r.append(fmt(p.vat, args.lang))
            r.append(fmt(p.net, args.lang) + (f" {p.currency}" if multi_ccy else ""))
            rows.append(r)
        if not multi_ccy:
            t = [L["total"], "", str(sum(len(p.txns) for p in payouts)), fmt(tot["charges"], args.lang),
                 fmt(tot["refunds"], args.lang), fmt(tot["other"], args.lang), fmt(-tot["fees"], args.lang)]
            if has_vat:
                t.append(fmt(vat_total, args.lang))
            t.append(fmt(tot["net"], args.lang))
            rows.append(t)
        story.append(_grid(rows, numeric_from=2, total_row=not multi_ccy, bold_last_col=True, lead_widths=[19, 24, 10]))
    story.append(Spacer(1, 10))

    # ------------------------------------------------- paid out after the period
    # Only meaningful when the export runs to the end of the period; otherwise the list is partial.
    after = paid_after(txns, start, end) if args.year_end and last_txn and last_txn >= end else []
    if args.year_end and not after:
        print("note: --year-end given but the export does not run to the end of the period, "
              "or nothing was paid out after it; no year-end section added", file=sys.stderr)
    if after and not multi_ccy:
        a_txns = [t for p in after for t in p.txns]
        story.append(KeepTogether([
            P(L["after_title"], "h2"),
            P(L["after_body"].format(first=fdate(min(t.when.date() for t in a_txns)),
                                     last=fdate(max(t.when.date() for t in a_txns)), end=fdate(end)), "muted"),
            Spacer(1, 4),
            _grid(_payout_rows(after, L, args.lang, has_vat, L["after_total"]), numeric_from=2, total_row=True,
                  bold_last_col=True, lead_widths=[19, 24, 10]),
        ]))
        story.append(Spacer(1, 10))

    # ----------------------------------------------------------------- checks
    def _row_ok(t: Txn) -> bool:
        diff = t.amount - t.fee - t.net
        if diff.copy_abs() <= Decimal("0.01"):
            return True
        # some regions deduct VAT on the fee separately from the Fee column
        return t.vat is not None and (diff - t.vat).copy_abs() <= Decimal("0.01")

    row_bad = [t for p in payouts for t in p.txns if not _row_ok(t)]
    checks = [
        (L["check_rows"], not row_bad, f"{len(row_bad)}" if row_bad else ""),
        (L["check_ccy"], not multi_ccy, ", ".join(currencies) if multi_ccy else currencies[0]),
    ]
    checks.append((L["check_complete"], True, ""))
    if partial:
        checks.append((L["check_left_out"], None, ", ".join(fdate(p.payout_date) for p in partial)))
    if bad_ids:
        checks.append((L["check_ids"], False, f"{len(bad_ids)} damaged by Excel"))
    pending_n = sum(1 for t in txns if not t.payout_id) if not args.include_pending else 0
    if pending_n:
        checks.append((L["check_pending"], True, str(pending_n)))
    crow = [[P(f"<b>{L['checks']}</b>"), "", ""]]
    for label, ok, note in checks:
        # ok: True = OK (green), False = needs a look (red), None = disclosed on the report (amber)
        colour, word = ("#067647", L["ok"]) if ok else ("#B54708", L["note"]) if ok is None else ("#B42318", L["fail"])
        crow.append([P(label), P(f"<font color='{colour}'><b>{word}</b></font>"), P(note, "muted")])
    ct = Table(crow, colWidths=[110 * mm, 22 * mm, None])
    ct.setStyle(TableStyle([
        ("SPAN", (0, 0), (-1, 0)),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
    ]))
    story += [KeepTogether([ct]), Spacer(1, 10)]

    if multi_ccy:
        print(f"warning: more than one currency ({', '.join(currencies)}); run one report per currency", file=sys.stderr)
    if row_bad:
        print(f"warning: {len(row_bad)} row(s) where Amount - Fee != Net; look before sending", file=sys.stderr)

    # ------------------------------------------------------------- source box
    prepared_by = company.get("prepared_by") or args.prepared_by
    src_lines = [
        f"{L['source']}: <b>{esc(src.name)}</b>",
        f"{L['source_hash']}: <font name='Courier' size='7'>{src_hash}</font>",
    ]
    if prepared_by:
        src_lines.append(f"{L['prepared_by']}: {esc(prepared_by)}")
    if has_vat:
        src_lines.append(L["vat_note"])
    src_lines.append(L["not_issued"])
    sb = Table([[P("<br/>".join(src_lines), "muted")]])
    sb.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, LINE), ("BACKGROUND", (0, 0), (-1, -1), WASH),
                            ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                            ("LEFTPADDING", (0, 0), (-1, -1), 7)]))
    story.append(KeepTogether([sb]))

    # ---------------------------------------------------------- detail pages
    # One block per payout, ending in a subtotal equal to the bank deposit, so each payout can be
    # filed as the supporting document for its own bookkeeping entry.
    def detail_blocks(groups: list[Payout], partial_note: bool) -> list:
        blocks: list = []
        for p in groups:
            ts = sorted(p.txns, key=lambda t: t.when)
            head = L["after_head" if partial_note else "payout_head"].format(end=fdate(end), date=fdate(p.payout_date) or L["pending"], id=esc(p.payout_id or L["pending"]),
                                           n=len(ts), net=fmt(p.net, args.lang), ccy=p.currency)
            hdr = [L["txn_date"], L["type"], L["order"], L["method"], L["customer_paid"], L["amount"], L["fee"]]
            if has_vat:
                hdr.append(L["vat_short"])
            hdr.append(L["net_short"])
            rows = [hdr]
            for t in ts:
                paid = ""
                if t.presentment_amount is not None and t.presentment_currency and t.presentment_currency != t.currency:
                    paid = f"{fmt(t.presentment_amount, args.lang)} {t.presentment_currency}"
                r = [t.when.strftime("%Y-%m-%d %H:%M"), t.type.capitalize(), t.order, t.method, paid,
                     fmt(t.amount, args.lang), fmt(t.fee, args.lang)]
                if has_vat:
                    r.append(fmt(t.vat, args.lang))
                r.append(fmt(t.net, args.lang))
                rows.append(r)
            tot_row = [L["after_total"] if partial_note else L["payout_total"], "", "", "", "",
                       fmt(sum((t.amount for t in ts), ZERO), args.lang), fmt(-sum((t.fee for t in ts), ZERO), args.lang)]
            if has_vat:
                tot_row.append(fmt(sum((t.vat or ZERO for t in ts), ZERO), args.lang))
            tot_row.append(fmt(p.net, args.lang))
            rows.append(tot_row)
            blocks += [P(head, "phead"),
                       _grid(rows, numeric_from=4, total_row=True, small=True, lead_widths=[23, 14, 14, 25]),
                       Spacer(1, 9)]
        return blocks

    if payouts and not args.no_detail:
        story.append(PageBreak())
        story.append(P(L["detail"], "h2"))
        story += detail_blocks(payouts, False)
        if after and not multi_ccy:
            story.append(P(L["after_detail"].format(end=fdate(end)), "h2keep"))
            story += detail_blocks(after, True)

    # ------------------------------------------------------ every-page chrome
    header_line = company["legal_name"]
    ids = "   ".join(x for x in (
        f"{L['org']} {company['org_number']}" if company.get("org_number") else "",
        f"{L['vat']} {company['vat_number']}" if company.get("vat_number") else "",
    ) if x)

    def chrome(canvas, page: int, total_pages: int):
        w, h = A4
        lm, rm = 15 * mm, 15 * mm
        canvas.saveState()
        if page > 1:
            canvas.setFont("Helvetica-Bold", 8.5)
            canvas.setFillColor(INK)
            canvas.drawString(lm, h - 12 * mm, header_line)
            canvas.setFont("Helvetica", 7.5)
            canvas.setFillColor(MUTED)
            canvas.drawString(lm, h - 15.5 * mm, ids)
            canvas.drawRightString(w - rm, h - 12 * mm, f"{L['title']} {report_no}")
            canvas.drawRightString(w - rm, h - 15.5 * mm, f"{start.isoformat()} - {end.isoformat()}")
            canvas.setStrokeColor(INK)
            canvas.setLineWidth(0.8)
            canvas.line(lm, h - 17.5 * mm, w - rm, h - 17.5 * mm)
        if args.draft:
            canvas.saveState()
            canvas.setFillColor(colors.Color(0.85, 0.2, 0.2, alpha=0.13))
            canvas.setFont("Helvetica-Bold", 46)
            canvas.translate(w / 2, h / 2)
            canvas.rotate(45)
            canvas.drawCentredString(0, 0, L["draft"])
            canvas.restoreState()
        canvas.setStrokeColor(LINE)
        canvas.setLineWidth(0.5)
        canvas.line(lm, 13 * mm, w - rm, 13 * mm)
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(MUTED)
        canvas.drawString(lm, 9 * mm, f"{header_line}  \u00b7  {ids}  \u00b7  {report_no}")
        canvas.drawRightString(w - rm, 9 * mm, f"{L['page']} {page} {L['of']} {total_pages}")
        canvas.restoreState()

    class NumberedCanvas(Canvas):
        def __init__(self, *a, **kw):
            super().__init__(*a, **kw)
            self._pages: list[dict] = []

        def showPage(self):
            self._pages.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            n = len(self._pages)
            for i, state in enumerate(self._pages, start=1):
                self.__dict__.update(state)
                chrome(self, i, n)
                super().showPage()
            super().save()

    doc = SimpleDocTemplate(
        str(out), pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=22 * mm, bottomMargin=18 * mm,
        title=f"{L['title']} {report_no}", author=prepared_by or "",
        subject=f"{company['legal_name']} {start.isoformat()} - {end.isoformat()}",
    )
    doc.build(story, canvasmaker=NumberedCanvas)
    return out


def _payout_rows(groups: list[Payout], L: dict, lang: str, has_vat: bool, total_label: str) -> list[list]:
    hdr = [L["payout_date"], L["payout_id"], L["count"], L["charges_short"], L["refunds_short"], L["other_short"], L["fees"]]
    if has_vat:
        hdr.append(L["vat_fees"])
    hdr.append(L["net"])
    rows = [hdr]
    for p in groups:
        r = [fdate(p.payout_date), p.payout_id or L["pending"], str(len(p.txns)), fmt(p.charges, lang),
             fmt(p.refunds, lang), fmt(p.other, lang), fmt(-p.fees, lang)]
        if has_vat:
            r.append(fmt(p.vat, lang))
        r.append(fmt(p.net, lang))
        rows.append(r)
    t = [total_label, "", str(sum(len(p.txns) for p in groups))]
    for attr in ("charges", "refunds", "other"):
        t.append(fmt(sum((getattr(p, attr) for p in groups), ZERO), lang))
    t.append(fmt(-sum((p.fees for p in groups), ZERO), lang))
    if has_vat:
        t.append(fmt(sum((p.vat or ZERO for p in groups), ZERO), lang))
    t.append(fmt(sum((p.net for p in groups), ZERO), lang))
    rows.append(t)
    return rows


def _grid(rows: list[list], numeric_from: int, total_row: bool, bold_last_col: bool = False, small: bool = False,
          lead_widths: list[float] | None = None) -> Table:
    fs = 7 if small else 7.8
    widths = None
    if lead_widths:
        full = 175 * mm  # frame width minus default padding
        rest = len(rows[0]) - len(lead_widths)
        each = (full - sum(lead_widths) * mm) / rest
        widths = [w * mm for w in lead_widths] + [each] * rest
    hs_l = ParagraphStyle("gh", fontName="Helvetica-Bold", fontSize=fs, leading=fs + 2, textColor=MUTED)
    hs_r = ParagraphStyle("ghr", parent=hs_l, alignment=2)
    rows = [[Paragraph(str(h), hs_r if i >= numeric_from else hs_l) for i, h in enumerate(rows[0])]] + rows[1:]
    t = Table(rows, repeatRows=1, hAlign="LEFT", colWidths=widths)
    style = [
        ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", fs),
        ("FONT", (0, 1), (-1, -1), "Helvetica", fs),
        ("TEXTCOLOR", (0, 0), (-1, 0), MUTED),
        ("TEXTCOLOR", (0, 1), (-1, -1), INK),
        ("ALIGN", (numeric_from, 0), (-1, -1), "RIGHT"),
        ("VALIGN", (0, 0), (-1, 0), "BOTTOM"),
        ("LINEBELOW", (0, 0), (-1, 0), 0.8, INK),
        ("LINEBELOW", (0, 1), (-1, -1), 0.3, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 2.6), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.6),
        ("LEFTPADDING", (0, 0), (-1, -1), 3.5), ("RIGHTPADDING", (0, 0), (-1, -1), 3.5),
    ]
    if bold_last_col:
        style.append(("FONT", (-1, 1), (-1, -1), "Helvetica-Bold", fs))
    if total_row:
        style += [("FONT", (0, -1), (-1, -1), "Helvetica-Bold", fs), ("LINEABOVE", (0, -1), (-1, -1), 0.8, INK),
                  ("BACKGROUND", (0, -1), (-1, -1), WASH)]
    t.setStyle(TableStyle(style))
    return t


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--company", required=True, help="JSON file with the merchant's legal details")
    ap.add_argument("--transactions", required=True, help="Shopify Payments transactions CSV export")
    ap.add_argument("--from", dest="date_from", required=True, help="first payout date, YYYY-MM-DD")
    ap.add_argument("--to", dest="date_to", required=True, help="last payout date, YYYY-MM-DD")
    ap.add_argument("--out", required=True, help="output PDF path")
    ap.add_argument("--lang", choices=sorted(LABELS), default="en")
    ap.add_argument("--report-no", help="override the report number")
    ap.add_argument("--prepared-by", default="", help="shown in the source box if not in the company file")
    ap.add_argument("--include-pending", action="store_true", help="include transactions not yet in a payout")
    ap.add_argument("--no-detail", action="store_true", help="skip the transaction list pages")
    ap.add_argument("--year-end", action="store_true",
                    help="add 'Paid out after this period' (sales in the period paid out later), for the "
                         "fiscal year-end report; monthly reports leave it out so they match the bank statement")
    ap.add_argument("--draft", action="store_true",
                    help="review copy: watermark every page DRAFT and allow Excel-damaged payout IDs")
    args = ap.parse_args(argv)
    out = build(args)
    print(out)


if __name__ == "__main__":
    main()
