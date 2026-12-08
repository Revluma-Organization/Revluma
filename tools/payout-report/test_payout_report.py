"""Run: python3 -m pytest tools/payout-report -q"""
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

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


def test_partly_covered_payout_is_left_out_of_the_totals_and_disclosed(tmp_path):
    # Export starts 25 Oct; the 2 Nov payout may hold sales from before then.
    head = ("Transaction Date,Type,Order,Card Brand,Card Source,Payout Status,Payout Date,Payout ID,"
            "Available On,Amount,Fee,Net,Checkout,Payment Method Name,Presentment Amount,"
            "Presentment Currency,Currency,VAT\n")
    rows = [
        "2026-10-25 10:00:00 +0100,charge,1,visa,online,paid,2026-11-02,111111111111,2026-10-29,100.00,2.00,98.00,#1,card,100.00,SEK,SEK,0.00",
        "2026-11-10 10:00:00 +0100,charge,2,visa,online,paid,2026-11-16,222222222222,2026-11-13,500.00,10.00,490.00,#2,card,500.00,SEK,SEK,0.00",
        "2026-11-11 10:00:00 +0100,charge,3,visa,online,paid,2026-11-16,222222222222,2026-11-13,300.00,6.00,294.00,#3,card,300.00,SEK,SEK,0.00",
        "2026-11-30 10:00:00 +0100,charge,4,visa,online,paid,2026-12-07,333333333333,2026-12-03,50.00,1.00,49.00,#4,card,50.00,SEK,SEK,0.00",
    ]
    csv_path = tmp_path / "t.csv"
    csv_path.write_text(head + "\n".join(rows) + "\n", encoding="utf-8")
    txns = pr.load_transactions(csv_path)
    kept = [p for p in pr.group_payouts(txns, date(2026, 11, 1), date(2026, 11, 30), False)
            if p not in pr.possibly_incomplete(pr.group_payouts(txns, date(2026, 11, 1), date(2026, 11, 30), False), txns)]
    assert [p.payout_id for p in kept] == ["222222222222"]

    out = tmp_path / "r.pdf"
    pr.main(["--company", str(HERE / "sample" / "company.json"), "--transactions", str(csv_path),
             "--from", "2026-11-01", "--to", "2026-11-30", "--out", str(out)])
    fitz = pytest.importorskip("pymupdf")
    text = " ".join(page.get_text() for page in fitz.open(str(out)))
    assert "784.00" in text            # net of the 16 Nov payout only
    assert "882.00" not in text        # never the total including the partial payout
    assert "Not included in this report" in text and "111111111111" in text


def test_paid_after_counts_only_rows_dated_in_the_period():
    from types import SimpleNamespace as NS
    from datetime import datetime
    mk = lambda d, pd, pid, net: NS(when=datetime(*d), payout_date=pd, payout_id=pid, payout_status="paid",
                                    currency="SEK", type="charge", amount=Decimal(net), fee=Decimal("0"),
                                    net=Decimal(net), vat=None)
    txns = [mk((2026, 11, 20), date(2026, 11, 30), "A", "10"),   # paid in period: not listed
            mk((2026, 11, 28), date(2026, 12, 7), "B", "20"),    # dated in period, paid after: listed
            mk((2026, 12, 1), date(2026, 12, 7), "B", "40")]     # same payout but dated after: not counted
    after = pr.paid_after(txns, date(2026, 11, 1), date(2026, 11, 30))
    assert [(p.payout_id, len(p.txns), p.net) for p in after] == [("B", 1, Decimal("20"))]


def test_paid_after_section_only_in_year_end_reports(tmp_path):
    fitz = pytest.importorskip("pymupdf")
    head = ("Transaction Date,Type,Order,Card Brand,Card Source,Payout Status,Payout Date,Payout ID,"
            "Available On,Amount,Fee,Net,Checkout,Payment Method Name,Presentment Amount,"
            "Presentment Currency,Currency,VAT\n")
    rows = [
        "2026-11-10 10:00:00 +0100,charge,2,visa,online,paid,2026-11-16,222222222222,2026-11-13,500.00,10.00,490.00,#2,card,500.00,SEK,SEK,0.00",
        "2026-11-30 10:00:00 +0100,charge,4,visa,online,paid,2026-12-07,333333333333,2026-12-03,50.00,1.00,49.00,#4,card,50.00,SEK,SEK,0.00",
    ]
    csv_path = tmp_path / "t.csv"
    csv_path.write_text(head + "\n".join(rows) + "\n", encoding="utf-8")
    base = ["--company", str(HERE / "sample" / "company.json"), "--transactions", str(csv_path),
            "--from", "2026-11-01", "--to", "2026-11-30"]
    pr.main(base + ["--out", str(tmp_path / "m.pdf")])
    pr.main(base + ["--out", str(tmp_path / "y.pdf"), "--year-end"])
    text = lambda f: " ".join(p.get_text() for p in fitz.open(str(tmp_path / f)))
    assert "Paid out after this period" not in text("m.pdf")
    assert "Paid out after this period" in text("y.pdf") and "333333333333" in text("y.pdf")
