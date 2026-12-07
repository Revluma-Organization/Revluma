#!/usr/bin/env python3
"""
Invoice for the done-for-you payout report service.

Seller details (name, address, bank account) and the invoice itself live in
JSON files under clients/, which is git-ignored: bank details and merchant
data never go in the repo.

    python3 invoice.py --seller clients/seller.json \
        --invoice clients/matsilver/invoice_RV-2026-001.json \
        --out out/RV-2026-001.pdf

seller.json
    {"name": "...", "trading_as": "Revluma", "address": ["..."],
     "email": "...", "website": "...",
     "bank": {"account_holder": "...", "bank_name": "...", "iban": "...",
              "swift": "...", "bank_address": "..."}}

invoice json
    {"number": "RV-2026-001", "date": "2026-12-07", "due_days": 30,
     "currency": "EUR",
     "customer": {"name": "...", "org_number": "...", "vat_number": "...",
                  "address": ["..."], "email": "..."},
     "lines": [{"description": "...", "detail": "...", "qty": 1, "unit_price": "40.00"}],
     "vat_note": "...", "notes": ["..."]}
"""
from __future__ import annotations

import argparse
import json
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas

INK = colors.HexColor("#0b0f1a")
MUTED = colors.HexColor("#5b6275")
LINE = colors.HexColor("#d9dce3")
ACCENT = colors.HexColor("#2563eb")
PANEL = colors.HexColor("#f4f6fa")


def money(v: Decimal) -> str:
    q = v.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return f"{q:,.2f}"


def iban_ok(iban: str) -> bool:
    s = iban.replace(" ", "").upper()
    if len(s) < 15 or not s.isalnum():
        return False
    r = s[4:] + s[:4]
    return int("".join(str(int(c, 36)) for c in r)) % 97 == 1


def group_iban(iban: str) -> str:
    s = iban.replace(" ", "").upper()
    return " ".join(s[i:i + 4] for i in range(0, len(s), 4))


def build(seller: dict, inv: dict, out: Path) -> dict:
    bank = seller["bank"]
    if not iban_ok(bank["iban"]):
        raise SystemExit(f"IBAN check failed: {bank['iban']}")
    cur = inv.get("currency", "EUR")
    issued = date.fromisoformat(inv["date"])
    due = issued + timedelta(days=int(inv.get("due_days", 30)))
    lines = []
    for ln in inv["lines"]:
        qty = Decimal(str(ln.get("qty", 1)))
        unit = Decimal(str(ln["unit_price"]))
        lines.append({**ln, "qty": qty, "unit": unit, "amount": qty * unit})
    total = sum((l["amount"] for l in lines), Decimal("0"))

    W, H = A4
    L, R = 20 * mm, W - 20 * mm
    c = Canvas(str(out), pagesize=A4)
    c.setTitle(f"Invoice {inv['number']}")
    c.setAuthor(seller.get("trading_as") or seller["name"])

    # Header: seller left, INVOICE right
    y = H - 24 * mm
    c.setFillColor(INK)
    c.setFont("Helvetica-Bold", 20)
    c.drawString(L, y, seller.get("trading_as") or seller["name"])
    c.setFont("Helvetica", 9)
    c.setFillColor(MUTED)
    yy = y - 6 * mm
    sub = [seller["name"]] if seller.get("trading_as") else []
    for s in sub + seller.get("address", []) + [x for x in (seller.get("email"), seller.get("website")) if x]:
        c.drawString(L, yy, s)
        yy -= 4.3 * mm
    c.setFillColor(ACCENT)
    c.setFont("Helvetica-Bold", 22)
    c.drawRightString(R, y, "INVOICE")
    c.setFont("Helvetica", 9)
    meta = [("Invoice no.", inv["number"]), ("Invoice date", issued.isoformat()),
            ("Due date", due.isoformat()), ("Currency", cur)]
    my = y - 7 * mm
    for k, v in meta:
        c.setFillColor(MUTED)
        c.drawRightString(R - 32 * mm, my, k)
        c.setFillColor(INK)
        c.setFont("Helvetica-Bold", 9)
        c.drawRightString(R, my, v)
        c.setFont("Helvetica", 9)
        my -= 4.6 * mm

    # Bill to
    y = min(yy, my) - 8 * mm
    c.setStrokeColor(INK)
    c.setLineWidth(0.8)
    c.line(L, y, R, y)
    y -= 8 * mm
    cu = inv["customer"]
    c.setFillColor(MUTED)
    c.setFont("Helvetica-Bold", 8)
    c.drawString(L, y, "BILL TO")
    y -= 5.5 * mm
    c.setFillColor(INK)
    c.setFont("Helvetica-Bold", 12)
    c.drawString(L, y, cu["name"])
    c.setFont("Helvetica", 9)
    y -= 5 * mm
    ids = []
    if cu.get("org_number"):
        ids.append(f"Org. no. {cu['org_number']}")
    if cu.get("vat_number"):
        ids.append(f"VAT no. {cu['vat_number']}")
    for s in ([" · ".join(ids)] if ids else []) + cu.get("address", []) + ([cu["email"]] if cu.get("email") else []):
        c.drawString(L, y, s)
        y -= 4.5 * mm

    # Lines table
    y -= 6 * mm
    cols = [L, R - 62 * mm, R - 38 * mm, R]
    c.setFillColor(PANEL)
    c.rect(L, y - 2.5 * mm, R - L, 8 * mm, stroke=0, fill=1)
    c.setFillColor(MUTED)
    c.setFont("Helvetica-Bold", 8.5)
    c.drawString(L + 3 * mm, y, "Description")
    c.drawRightString(cols[1] + 8 * mm, y, "Qty")
    c.drawRightString(cols[2] + 10 * mm, y, f"Unit ({cur})")
    c.drawRightString(R - 3 * mm, y, f"Amount ({cur})")
    y -= 10 * mm
    for ln in lines:
        c.setFillColor(INK)
        c.setFont("Helvetica-Bold", 9.5)
        c.drawString(L + 3 * mm, y, ln["description"])
        c.setFont("Helvetica", 9.5)
        c.drawRightString(cols[1] + 8 * mm, y, f"{ln['qty']:g}")
        c.drawRightString(cols[2] + 10 * mm, y, money(ln["unit"]))
        c.drawRightString(R - 3 * mm, y, money(ln["amount"]))
        dy = y
        for d in ([ln["detail"]] if isinstance(ln.get("detail"), str) else ln.get("detail", [])):
            dy -= 4.4 * mm
            c.setFillColor(MUTED)
            c.setFont("Helvetica", 8.5)
            c.drawString(L + 3 * mm, dy, d)
        y = dy - 4 * mm
        c.setStrokeColor(LINE)
        c.setLineWidth(0.5)
        c.line(L, y, R, y)
        y -= 6.5 * mm

    # Totals
    y -= 1 * mm
    tx = R - 70 * mm
    c.setFont("Helvetica", 9.5)
    c.setFillColor(MUTED)
    c.drawString(tx, y, "Subtotal")
    c.setFillColor(INK)
    c.drawRightString(R - 3 * mm, y, money(total))
    y -= 5.5 * mm
    c.setFillColor(MUTED)
    c.drawString(tx, y, "VAT")
    c.setFillColor(INK)
    c.drawRightString(R - 3 * mm, y, "0.00")
    y -= 4 * mm
    c.setStrokeColor(ACCENT)
    c.setLineWidth(1.2)
    c.rect(tx - 3 * mm, y - 9 * mm, R - tx + 3 * mm, 11 * mm, stroke=1, fill=0)
    c.setFillColor(INK)
    c.setFont("Helvetica-Bold", 11)
    c.drawString(tx, y - 5.5 * mm, f"Total due ({cur})")
    c.setFont("Helvetica-Bold", 14)
    c.drawRightString(R - 3 * mm, y - 5.8 * mm, money(total))
    y -= 16 * mm

    if inv.get("vat_note"):
        c.setFillColor(MUTED)
        c.setFont("Helvetica-Oblique", 8.5)
        for s in _wrap(c, inv["vat_note"], "Helvetica-Oblique", 8.5, R - L):
            c.drawString(L, y, s)
            y -= 4.2 * mm
        y -= 3 * mm

    # Payment box
    rows = [("Account holder", bank["account_holder"]), ("Bank", bank["bank_name"]),
            ("IBAN", group_iban(bank["iban"])), ("SWIFT / BIC", bank["swift"]),
            ("Bank address", bank.get("bank_address", "")),
            ("Payment reference", inv["number"])]
    box_h = (len(rows) * 5.2 + 12) * mm
    c.setFillColor(PANEL)
    c.setStrokeColor(LINE)
    c.roundRect(L, y - box_h, R - L, box_h, 2 * mm, stroke=1, fill=1)
    by = y - 7 * mm
    c.setFillColor(INK)
    c.setFont("Helvetica-Bold", 10)
    c.drawString(L + 5 * mm, by, f"Payment by bank transfer in {cur}")
    by -= 6.5 * mm
    for k, v in rows:
        if not v:
            continue
        c.setFillColor(MUTED)
        c.setFont("Helvetica", 9)
        c.drawString(L + 5 * mm, by, k)
        c.setFillColor(INK)
        c.setFont("Courier-Bold" if k in ("IBAN", "SWIFT / BIC") else "Helvetica-Bold", 9.5 if k == "IBAN" else 9)
        c.drawString(L + 45 * mm, by, v)
        by -= 5.2 * mm
    y -= box_h + 7 * mm

    c.setFont("Helvetica", 8.5)
    c.setFillColor(MUTED)
    for n in inv.get("notes", []):
        for s in _wrap(c, n, "Helvetica", 8.5, R - L):
            c.drawString(L, y, s)
            y -= 4.2 * mm
        y -= 1.5 * mm

    c.setStrokeColor(LINE)
    c.setLineWidth(0.5)
    c.line(L, 14 * mm, R, 14 * mm)
    c.setFont("Helvetica", 7.5)
    c.setFillColor(MUTED)
    foot = " · ".join(x for x in (seller.get("trading_as"), seller["name"], seller.get("email"), seller.get("website")) if x)
    c.drawString(L, 10 * mm, foot)
    c.drawRightString(R, 10 * mm, f"Invoice {inv['number']}")
    c.showPage()
    c.save()
    return {"total": money(total), "currency": cur, "due": due.isoformat()}


def _wrap(c: Canvas, text: str, font: str, size: float, width: float) -> list[str]:
    words, out, cur = text.split(), [], ""
    for w in words:
        t = f"{cur} {w}".strip()
        if c.stringWidth(t, font, size) <= width:
            cur = t
        else:
            out.append(cur)
            cur = w
    if cur:
        out.append(cur)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seller", required=True)
    ap.add_argument("--invoice", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    seller = json.loads(Path(a.seller).read_text(encoding="utf-8"))
    inv = json.loads(Path(a.invoice).read_text(encoding="utf-8"))
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    r = build(seller, inv, Path(a.out))
    print(f"{a.out}  total {r['total']} {r['currency']}  due {r['due']}")


if __name__ == "__main__":
    main()
