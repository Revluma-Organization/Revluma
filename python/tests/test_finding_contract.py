"""Finding contract v2 parity (revenue-leak program, Phase 2, gate 2.3).

Bidirectional pin with the Node implementation
(Backend/src/services/findingContractV2.js):

* the golden fixture written by scripts/gen_finding_contract_golden.py is
  re-derived here, so neither side can drift without regenerating it
  deliberately (the Node test compares the same fixture);
* every contract the Node detectors build for all 23 finding types
  (findingContractV2.samples.json, checked for staleness by the Node test)
  validates in Python, and Python's deduplicated aggregate over them equals
  Node's exactly.
"""
import json
import math
from pathlib import Path

import pytest

from src.intelligence import finding_contract as fc
from src.intelligence.evidence import evidence_context
from src.intelligence.finding_evidence import retrieve_finding_evidence

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = ROOT / "Backend" / "src" / "services" / "__tests__" / "findingContractV2.golden.json"
SAMPLES = ROOT / "Backend" / "src" / "services" / "__tests__" / "findingContractV2.samples.json"


@pytest.fixture(scope="module")
def golden():
    return json.loads(GOLDEN.read_text())


@pytest.fixture(scope="module")
def samples():
    return json.loads(SAMPLES.read_text())


def _close(actual, expected):
    if expected is None or actual is None:
        assert actual == expected
    elif isinstance(expected, dict):
        assert set(actual) >= set(expected)
        for key, value in expected.items():
            _close(actual[key], value)
    else:
        assert math.isclose(actual, expected, rel_tol=0, abs_tol=1e-12), (actual, expected)


def test_golden_is_reproduced_exactly(golden):
    """Regenerating the golden from the current Python code changes nothing."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("gen", ROOT / "python" / "scripts" / "gen_finding_contract_golden.py")
    gen = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gen)
    assert json.loads(json.dumps(gen.build())) == golden


def test_golden_statistics(golden):
    for row in golden["wilson"]:
        _close(fc.wilson_interval(*row["input"]), row["expected"])
    for row in golden["newcombe"]:
        _close(fc.newcombe_difference(*row["input"]), row["expected"])
    for row in golden["rate_ratio"]:
        _close(fc.rate_ratio_interval(*row["input"]), row["expected"])


def test_golden_validator(golden):
    assert len(golden["validate"]) >= 40
    for row in golden["validate"]:
        assert fc.validate_contract(row["contract"], row["type"]) == row["expected"], row["name"]


def test_golden_money_at_risk(golden):
    for row in golden["money_at_risk"]:
        assert fc.money_at_risk(row["findings"]) == row["expected"], row["name"]


def test_golden_recurrence_and_projection(golden):
    for row in golden["merge_recurrence"]:
        assert fc.merge_recurrence(row["previous"], row["next"]) == row["expected"], row["name"]
    for row in golden["bounded_contract"]:
        assert fc.bounded_contract(row["contract"], row["type"]) == row["expected"], row["name"]


def test_statistics_match_known_values():
    w = fc.wilson_interval(10, 100)
    assert 0.05 < w["low"] < 0.1 < w["high"] < 0.18
    assert fc.wilson_interval(0, 0) is None
    assert fc.wilson_interval(3, 2) is None
    d = fc.newcombe_difference(60, 1000, 20, 1000)
    assert 0 < d["low"] < d["point"] < d["high"] and d["z"] > 4
    r = fc.rate_ratio_interval(10, 30)
    assert r["high"] < 1 and math.isclose(r["point"], 1 / 3)


def test_every_node_detector_contract_validates_in_python(samples):
    assert samples["contract_version"] == fc.CONTRACT_VERSION
    types = {s["type"] for s in samples["samples"]}
    assert types == set(fc.TYPE_CERTAINTY), "all 48 detector types are covered"
    assert len(fc.TYPE_CERTAINTY) == 48
    for sample in samples["samples"]:
        contract = sample["contract"]
        assert fc.validate_contract(contract, sample["type"]) == [], sample["name"]
        if contract["finding_kind"] == fc.KIND_MONEY:
            money = contract["money"]
            assert money["low"] <= money["likely"] <= money["high"]
            assert money["method_id"] in fc.METHODS
            assert money["headline_amount"] == money["low"]
        else:
            assert contract["non_money_type"] in fc.NON_MONEY_TYPES
            assert contract["money"] is None


def test_python_aggregate_equals_node_over_detector_output(samples):
    findings = [{"id": s["name"], "type": s["type"], "store_id": s["store_id"], "status": "open",
                 "evidence": {"contract_v2": s["contract"]}} for s in samples["samples"]]
    assert fc.money_at_risk(findings) == samples["money_at_risk"]


def test_overlapping_findings_never_double_count(samples):
    """Gate 2.2 on the Python side: per overlap group only the largest low is counted."""
    findings = [{"id": s["name"], "type": s["type"], "store_id": s["store_id"], "status": "open",
                 "evidence": {"contract_v2": s["contract"]}} for s in samples["samples"]]
    result = fc.money_at_risk(findings)
    for store in result["stores"]:
        for currency in store["currencies"]:
            counted = sum(round(group["counted"]["low"] * 100) for group in currency["groups"])
            assert round(currency["low"] * 100) == counted
            listed = [g["counted"]["finding_id"] for g in currency["groups"]] + \
                [o["finding_id"] for g in currency["groups"] for o in g["overlapping"]]
            assert len(listed) == len(set(listed))
    # A finding duplicated under another id is counted once.
    money = next(f for f in findings if f["evidence"]["contract_v2"]["finding_kind"] == "money")
    doubled = fc.money_at_risk([money, {**money, "id": "copy"}])
    assert doubled["stores"][0]["currencies"][0]["low"] == money["evidence"]["contract_v2"]["money"]["low"]


class _Result:
    def __init__(self, rows):
        self.rows = rows

    def mappings(self):
        return self

    def all(self):
        return self.rows


class _DB:
    def __init__(self, rows):
        self.rows = rows

    def execute(self, statement, params=None):
        sql = str(statement)
        findings_only = "FROM intelligence_findings f" in sql and "FROM orders" not in sql and "FROM order_transactions" not in sql
        return _Result(self.rows if findings_only else [])


def test_finding_evidence_exposes_valid_contract_only(samples):
    from datetime import datetime, timezone
    now = datetime(2026, 12, 4, 20, 0, tzinfo=timezone.utc)
    sample = next(s for s in samples["samples"] if s["name"] == "abandoned_checkouts_open")
    base = {"store_id": sample["store_id"], "type": sample["type"], "severity": "medium", "status": "open",
            "title": "Open checkouts", "description": "d", "action": {}, "dedupe_key": "k",
            "detected_at": now, "acknowledged_at": None, "resolved_at": None, "dismissed_at": None, "updated_at": now}
    good = {**base, "id": "11111111-1111-4111-8111-111111111111",
            "evidence": {"verified": True, "complete": True, "openAbandonedValue": 20.13, "contract_v2": sample["contract"]}}
    bad_contract = {**sample["contract"], "money": {**sample["contract"]["money"], "low": 99.0}}
    bad = {**base, "id": "22222222-2222-4222-8222-222222222222",
           "evidence": {"verified": True, "complete": True, "contract_v2": bad_contract}}
    legacy = {**base, "id": "33333333-3333-4333-8333-333333333333", "evidence": {"verified": True, "complete": True}}
    org = "44444444-4444-4444-8444-444444444444"
    with evidence_context(org, [sample["store_id"]]):
        result = retrieve_finding_evidence(org, _DB([good, bad, legacy]), now=now)
    by_id = {item["value"]["finding_id"]: item["value"] for item in result["items"]}
    contract = by_id[good["id"]]["finding_contract"]
    assert contract["money"]["low"] == 20.13 and contract["money"]["method_id"] == "recorded_open_checkout_value_v1"
    assert contract["finding_kind"] == "money" and contract["certainty_class"] == "deterministic"
    assert by_id[bad["id"]]["finding_contract"] is None
    assert by_id[legacy["id"]]["finding_contract"] is None
    # The raw nested contract never leaks into the scalar evidence allowlist.
    assert "contract_v2" not in by_id[good["id"]]["supporting_evidence"]
