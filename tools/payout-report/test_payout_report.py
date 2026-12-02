"""Run: python3 -m pytest tools/payout-report -q"""
from datetime import date
from decimal import Decimal
from pathlib import Path

import payout_report as pr

HERE = Path(__file__).parent
SAMPLE = HERE / "sample" / "transactions_sample.csv"


def test_totals_match_an_independent_sum():
    txns = pr.load_transactions(SAMPLE)
    payouts = pr.group_payouts(txns, date(2026, 11, 23), date(2026, 11, 29), include_pending=False)
    assert [p.payout_date.isoformat() for p in payouts] == [
        "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"]
    assert sum(p.charges for p in payouts) == Decimal("22616.00")
    assert sum(p.refunds for p in payouts) == Decimal("-649.00")
    assert sum(p.other for p in payouts) == Decimal("-150.00")
    assert sum(p.fees for p in payouts) == Decimal("465.69")
    assert sum(p.net for p in payouts) == Decimal("21351.31")
    for p in payouts:
        assert p.charges + p.refunds + p.other - p.fees == p.net


def test_pending_left_out_unless_asked():
    txns = pr.load_transactions(SAMPLE)
    wide = (date(2026, 11, 1), date(2026, 12, 31))
    assert all(p.payout_id for p in pr.group_payouts(txns, *wide, include_pending=False))
    assert any(not p.payout_id for p in pr.group_payouts(txns, *wide, include_pending=True))


def test_swedish_number_format():
    assert pr.fmt(Decimal("-1234.5"), "sv") == "-1\u00a0234,50"
    assert pr.fmt(Decimal("1234.5"), "en") == "1,234.50"


def test_pdf_builds_in_both_languages(tmp_path):
    for lang in ("en", "sv"):
        out = tmp_path / f"r-{lang}.pdf"
        pr.main(["--company", str(HERE / "sample" / "company.json"), "--transactions", str(SAMPLE),
                 "--from", "2026-11-23", "--to", "2026-11-29", "--lang", lang, "--out", str(out)])
        data = out.read_bytes()
        assert data.startswith(b"%PDF") and len(data) > 3000
