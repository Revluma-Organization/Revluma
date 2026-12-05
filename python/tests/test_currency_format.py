"""Money is shown in the store's own currency sign, never an assumed dollar."""

from types import SimpleNamespace

from src.agents.investigation import OUTCOME_CLAIM_PATTERNS, _money_text
from src.intelligence.currency_format import (
    CURRENCY_SYMBOLS, currency_symbol, format_money, money_or_amount)
from src.intelligence.finding_prioritization import _money_text as finding_money
from src.intelligence.morning_briefing import _revenue_money


def test_store_currency_signs():
    assert format_money(12500, "NGN") == "₦12,500.00"
    assert format_money(642.3, "USD") == "$642.30"
    assert format_money(-3.1, "EUR") == "-€3.10"
    assert format_money("30.31", "gbp") == "£30.31"
    assert format_money(1234.5, "CAD") == "CA$1,234.50"
    assert format_money(1234.5, "ZAR") == "R 1,234.50"
    assert format_money(1250, "KES") == "KES 1,250.00"
    assert format_money(40, "SGD") == "SGD 40.00"
    assert format_money(1234.5, "JPY") == "¥1,235"
    assert currency_symbol("NGN") == "₦"
    assert CURRENCY_SYMBOLS["USD"] == "$"


def test_unknown_currency_is_never_dollars():
    assert format_money(10, None) is None
    assert format_money(10, "dollars") is None
    assert money_or_amount(1250, None) == "1,250.00"
    assert _money_text("10", None) == "unavailable"


def test_narratives_use_the_naira_sign():
    assert _money_text("1000", "NGN") == "₦1,000.00"
    assert finding_money(80, "NGN") == "₦80.00"
    state = SimpleNamespace(revenue_currency="NGN")
    assert _revenue_money(state, 42510.5) == "₦42,510.50"
    assert _revenue_money(SimpleNamespace(revenue_currency=None), 5) == "5.00"


def test_outcome_claims_are_caught_in_any_currency_sign():
    for text in ("You recovered ₦5,000 last week.", "Revluma saved GH₵200.",
                 "You lost €40.", "An opportunity worth CA$300."):
        assert any(p.search(text) for p in OUTCOME_CLAIM_PATTERNS), text
