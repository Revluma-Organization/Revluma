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


def test_excel_resaved_export_is_read_and_damage_is_caught(tmp_path):
    # Swedish Excel re-saves with ";" and turns 12-digit payout IDs into 1,67381E+11.
    src = SAMPLE.read_text(encoding="utf-8").splitlines()
    rows = [line.replace(",", ";") for line in src]
    damaged = tmp_path / "excel.csv"
    damaged.write_text("\n".join(r.replace(";118200003652;", ";1,182E+11;") for r in rows), encoding="utf-8")
    txns = pr.load_transactions(damaged)
    assert len(txns) == len(src) - 1
    assert pr.damaged_ids(txns) == ["1,182E+11"]
    args = ["--company", str(HERE / "sample" / "company.json"), "--transactions", str(damaged),
            "--from", "2026-11-01", "--to", "2026-11-30", "--out", str(tmp_path / "r.pdf")]
    import pytest
    with pytest.raises(SystemExit):
        pr.main(args)
    pr.main(args + ["--draft"])
    assert (tmp_path / "r.pdf").read_bytes().startswith(b"%PDF")


def test_payouts_outside_the_export_window_are_flagged():
    # Export of sales 1-30 Nov, weekly Monday payouts (the Matsilver pattern).
    from types import SimpleNamespace as NS
    from datetime import datetime
    txns = [NS(when=datetime(2026, 11, d)) for d in (1, 15, 30)]
    payouts = [NS(payout_date=date(2026, 11, d) if d < 32 else date(2026, 12, 7)) for d in (9, 16, 23, 30, 37)]
    flagged = [p.payout_date.isoformat() for p in pr.possibly_incomplete(payouts, txns)]
    # 9 Nov can hold late-October sales; 7 Dec can hold 1-2 Dec sales. The rest are covered.
    assert flagged == ["2026-11-09", "2026-12-07"]
