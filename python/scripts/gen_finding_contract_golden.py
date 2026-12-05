"""Generate the finding-contract-v2 golden fixture (revenue-leak program, Phase 2).

Run (from the python/ directory):
    python scripts/gen_finding_contract_golden.py

Writes Backend/src/services/__tests__/findingContractV2.golden.json: the
outputs of the AUTHORITATIVE Python implementation
(python/src/intelligence/finding_contract.py) for a fixed battery of inputs —
statistics, contract validation, recurrence merging and the deduplicated
money-at-risk aggregate. The Node mirror test
(Backend/src/services/__tests__/findingContractV2.test.js) feeds the same
inputs to findingContractV2.js and compares; python/tests/test_finding_contract.py
re-derives every expected value (bidirectional pin, REV-DEC-0013 pattern).

Regenerate ONLY after a deliberate, documented contract change, and update the
Node mirror and the decision log in the same change.
"""
import copy
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.intelligence import finding_contract as fc  # noqa: E402

OUT = ROOT.parent / "Backend" / "src" / "services" / "__tests__" / "findingContractV2.golden.json"

STORE_A = "22222222-2222-4222-8222-222222222222"
STORE_B = "33333333-3333-4333-8333-333333333333"


def recurrence(day="2026-12-04"):
    return {"seen": 1, "windows": 1, "window": "utc_day", "basis": "detector_history", "lookback": 28,
            "first_seen": day, "last_seen": day, "seen_days": [day]}


def plan(metric="open_abandoned_checkout_value"):
    return {"metric": metric, "success_condition": "The condition is gone on the next check.",
            "recheck": "every_sync", "window_days": 30, "measurement": None}


def recorded_confidence(n=2):
    return {"level": "recorded", "interval": None, "sample_size": {"n": n, "minimum": None},
            "test": {"name": "recorded_fact", "statistic": None, "threshold": None},
            "baseline": {"kind": "none_recorded_state", "description": "Recorded records."}, "benchmark": None}


def recorded_money_contract(amount, method="recorded_open_checkout_value_v1", basis="recorded_cart_value",
                            group="conversion_loss", currency="USD"):
    return {
        "version": fc.CONTRACT_VERSION, "finding_kind": "money", "non_money_type": None,
        "certainty_class": "deterministic",
        "money": {"low": amount, "likely": amount, "high": amount, "currency": currency,
                  "period": {"kind": "window", "days": 30, "start": None, "end": "2026-12-04T19:53:46.876Z"},
                  "method_id": method, "basis": basis, "inputs": {"open_checkouts": 2},
                  "headline": "low", "headline_amount": amount},
        "confidence": recorded_confidence(), "recurrence": recurrence(), "overlap_group": group,
        "cause_links": [{"type": "abandonment_checkout_errors", "relation": "possible_cause", "observed": False}],
        "verification_plan": plan(),
    }


def estimate_contract(low, likely, high, currency="USD", interval_low=0.004, n=6000, minimum=300):
    return {
        "version": fc.CONTRACT_VERSION, "finding_kind": "money", "non_money_type": None,
        "certainty_class": "statistical",
        "money": {"low": low, "likely": likely, "high": high, "currency": currency,
                  "period": {"kind": "window", "days": 28, "start": "2026-11-06", "end": "2026-12-04"},
                  "method_id": "affected_x_rate_gap_interval_x_aov_v2", "basis": "estimate_interval",
                  "inputs": {"affected_count": 3000, "rate_gap_low": interval_low, "average_order_value": 50},
                  "headline": "low", "headline_amount": low},
        "confidence": {"level": "high",
                       "interval": {"of": "rate_gap", "low": interval_low, "point": 0.01, "high": 0.016,
                                    "level": 0.95, "method": "newcombe_hybrid_score"},
                       "sample_size": {"n": n, "minimum": minimum, "per_arm_minimum": minimum},
                       "test": {"name": "two_proportion_z", "statistic": 4.1, "threshold": 3},
                       "baseline": {"kind": "store_own_segments", "description": "Other sessions of the store."},
                       "benchmark": None},
        "recurrence": {"seen": 4, "windows": 4, "window": "week", "basis": "measured_in_evidence"},
        "overlap_group": "conversion_loss",
        "cause_links": [{"type": "mobile_engagement_gap", "relation": "related_symptom", "observed": True}],
        "verification_plan": plan("segment_checkout_completion_rate"),
    }


def non_money_contract(kind="availability_state", certainty="deterministic"):
    return {
        "version": fc.CONTRACT_VERSION, "finding_kind": "non_money", "non_money_type": kind,
        "certainty_class": certainty, "money": None, "confidence": recorded_confidence(7),
        "recurrence": recurrence(), "overlap_group": None, "cause_links": [],
        "verification_plan": plan("out_of_stock_tracked_variants"),
    }


def mutate(contract, path, value, delete=False):
    item = copy.deepcopy(contract)
    target = item
    for key in path[:-1]:
        target = target[key]
    if delete:
        del target[path[-1]]
    else:
        target[path[-1]] = value
    return item


def finding(fid, ftype, contract, store=STORE_A, status="open"):
    return {"id": fid, "type": ftype, "store_id": store, "status": status, "evidence": {"contract_v2": contract}}


def build():
    wilson_inputs = [(0, 10), (1, 10), (5, 10), (10, 10), (45, 3000), (105, 3000), (12, 80), (30, 120), (1, 1), (0, 0), (11, 10)]
    newcombe_inputs = [(105, 3000, 45, 3000), (400, 5000, 160, 4000), (70, 120, 8, 40), (110, 200, 6, 40),
                       (16, 40, 4, 40), (5, 10, 5, 10), (0, 10, 0, 10), (1, 0, 1, 10)]
    rate_inputs = [(10, 30), (30, 10), (0, 12), (12, 0), (20, 20), (0, 0)]

    money_det = recorded_money_contract(20.13)
    money_stat = estimate_contract(1826.9, 3000, 4218.3)
    non_money = non_money_contract()
    validate_cases = [
        ("valid_recorded_money", "abandoned_checkouts_open", money_det),
        ("valid_estimate_money", "funnel_segment_conversion_gap", money_stat),
        ("valid_non_money", "inventory_stockouts", non_money),
        ("valid_unquantified_rate_gap", "abandonment_payment_failures",
         mutate(mutate(non_money_contract("unquantified_rate_gap", "statistical"), ["confidence"],
                       {"level": "moderate", "interval": {"of": "failed_payment_order_share", "low": 0.09, "point": 0.15, "high": 0.24,
                                                          "level": 0.95, "method": "wilson_score"},
                        "sample_size": {"n": 80, "minimum": 15, "per_arm_minimum": 20},
                        "test": {"name": "wilson_interval", "statistic": None, "threshold": None},
                        "baseline": {"kind": "none_recorded_state", "description": "Recorded."}, "benchmark": None}),
                ["verification_plan", "metric"], "failed_payment_order_share")),
        ("valid_descriptive_metric_change", "revenue_change",
         mutate(non_money_contract("metric_change", "statistical"), ["confidence", "level"], "descriptive")),
        ("wrong_version", "abandoned_checkouts_open", mutate(money_det, ["version"], "finding-contract-v1")),
        ("certainty_mismatch_for_type", "abandoned_checkouts_open", mutate(money_det, ["certainty_class"], "statistical")),
        ("unknown_certainty", None, mutate(money_det, ["certainty_class"], "probable")),
        ("money_low_above_likely", "abandoned_checkouts_open", mutate(money_det, ["money", "low"], 25.0)),
        ("money_negative", "abandoned_checkouts_open", mutate(money_det, ["money", "high"], -1)),
        ("money_missing_high", "abandoned_checkouts_open", mutate(money_det, ["money", "high"], None, delete=True)),
        ("money_bad_currency", "abandoned_checkouts_open", mutate(money_det, ["money", "currency"], "usd")),
        ("money_unknown_method", "abandoned_checkouts_open", mutate(money_det, ["money", "method_id"], "guess_v1")),
        ("money_prototype_method", "abandoned_checkouts_open", mutate(money_det, ["money", "method_id"], "toString")),
        ("money_basis_mismatch", "abandoned_checkouts_open", mutate(money_det, ["money", "basis"], "recorded_order_value")),
        ("money_missing_period", "abandoned_checkouts_open", mutate(money_det, ["money", "period"], None)),
        ("money_inputs_missing", "abandoned_checkouts_open", mutate(money_det, ["money", "inputs"], None, delete=True)),
        ("money_headline_not_low", "abandoned_checkouts_open", mutate(money_det, ["money", "headline"], "likely")),
        ("money_headline_amount_wrong", "funnel_segment_conversion_gap", mutate(money_stat, ["money", "headline_amount"], 3000)),
        ("money_with_non_money_type", "abandoned_checkouts_open", mutate(money_det, ["non_money_type"], "data_gap")),
        ("money_unknown_overlap_group", "abandoned_checkouts_open", mutate(money_det, ["overlap_group"], "everything")),
        ("money_method_certainty_mismatch", None, mutate(money_stat, ["certainty_class"], "deterministic")),
        ("non_money_with_money", "inventory_stockouts", mutate(non_money, ["money"], money_det["money"])),
        ("non_money_untyped", "inventory_stockouts", mutate(non_money, ["non_money_type"], None)),
        ("non_money_unknown_type", "inventory_stockouts", mutate(non_money, ["non_money_type"], "vibes")),
        ("non_money_with_overlap_group", "inventory_stockouts", mutate(non_money, ["overlap_group"], "conversion_loss")),
        ("non_money_missing_money_key", "inventory_stockouts", mutate(non_money, ["money"], None, delete=True)),
        ("unknown_kind", None, mutate(non_money, ["finding_kind"], "maybe")),
        ("bad_confidence_level", "inventory_stockouts", mutate(non_money, ["confidence", "level"], "certain")),
        ("missing_test", "inventory_stockouts", mutate(non_money, ["confidence", "test"], None)),
        ("missing_sample_size", "inventory_stockouts", mutate(non_money, ["confidence", "sample_size"], None)),
        ("industry_baseline", "inventory_stockouts", mutate(non_money, ["confidence", "baseline", "kind"], "industry_benchmark")),
        ("benchmark_not_labelled_context", "inventory_stockouts",
         mutate(non_money, ["confidence", "benchmark"], {"label": "Industry average 2.5%", "role": "baseline"})),
        ("benchmark_labelled_context", "inventory_stockouts",
         mutate(non_money, ["confidence", "benchmark"], {"label": "Industry average 2.5%", "role": "context_only"})),
        ("statistical_without_interval", "funnel_segment_conversion_gap", mutate(money_stat, ["confidence", "interval"], None)),
        ("statistical_interval_reversed", "funnel_segment_conversion_gap",
         mutate(money_stat, ["confidence", "interval", "low"], 0.5)),
        ("statistical_sample_below_minimum", "funnel_segment_conversion_gap", mutate(money_stat, ["confidence", "sample_size", "n"], 120)),
        ("statistical_sample_missing", "funnel_segment_conversion_gap", mutate(money_stat, ["confidence", "sample_size", "n"], None)),
        ("statistical_money_interval_includes_zero", "funnel_segment_conversion_gap",
         mutate(money_stat, ["confidence", "interval", "low"], -0.001)),
        ("recurrence_seen_above_windows", "inventory_stockouts", mutate(non_money, ["recurrence", "seen"], 5)),
        ("recurrence_zero_windows", "inventory_stockouts", mutate(non_money, ["recurrence", "windows"], 0)),
        ("recurrence_missing", "inventory_stockouts", mutate(non_money, ["recurrence"], None, delete=True)),
        ("cause_links_not_list", "inventory_stockouts", mutate(non_money, ["cause_links"], {"type": "x"})),
        ("verification_plan_missing_metric", "inventory_stockouts", mutate(non_money, ["verification_plan", "metric"], None)),
        ("not_an_object", None, None),
        # Phase 3 detector wave A: new methods and overlap groups.
        ("valid_wave_a_discount_given", "discount_dependence",
         recorded_money_contract(319.79, "recorded_discount_amount_v1", "recorded_discount_amount", "discount_given")),
        ("valid_wave_a_chargeback_exposure", "high_risk_orders_fulfilled",
         recorded_money_contract(84.5, "recorded_high_risk_order_value_v1", "recorded_order_value", "chargeback_exposure")),
        ("wave_a_method_basis_mismatch", "abandoned_checkout_recovery_gap",
         recorded_money_contract(642.3, "recorded_unrecovered_checkout_value_v1", "recorded_order_value")),
        ("wave_a_statistical_type_with_recorded_certainty", "theme_change_conversion_drop", non_money_contract("metric_change")),
        # Phase 4 detector wave B: non-money types; statistical ones must say so.
        ("valid_wave_b_catalog_state", "price_anomaly", non_money_contract("catalog_state")),
        ("wave_b_statistical_type_with_recorded_certainty", "traffic_decline", non_money_contract("metric_change")),
    ]

    aggregate_cases = [
        ("overlap_same_group_counts_only_largest", [
            finding("f-open", "abandoned_checkouts_open", recorded_money_contract(20.13)),
            finding("f-oos", "abandonment_out_of_stock_items", recorded_money_contract(210, "recorded_out_of_stock_checkout_value_v1")),
            finding("f-seg", "funnel_segment_conversion_gap", estimate_contract(1826.9, 3000, 4218.3)),
            finding("f-stage", "funnel_stage_rate_drop", estimate_contract(2271.06, 3000, 3724.92, n=9000, minimum=30)),
        ]),
        ("distinct_groups_are_summed", [
            finding("f-open", "abandoned_checkouts_open", recorded_money_contract(20.13)),
            finding("f-backlog", "unfulfilled_orders_backlog",
                    recorded_money_contract(667.47, "recorded_unfulfilled_order_value_v1", "recorded_order_value", "unfulfilled_order_value")),
            finding("f-refund", "refund_increase",
                    recorded_money_contract(200.25, "refund_excess_over_prior_window_v1", "recorded_refund_amount", "refund_excess")),
            finding("f-stock", "inventory_stockouts", non_money_contract()),
        ]),
        ("same_dollar_reported_twice_counts_once", [
            finding("f-open-1", "abandoned_checkouts_open", recorded_money_contract(642.3)),
            finding("f-open-2", "abandoned_checkouts_open", recorded_money_contract(642.3)),
        ]),
        ("tie_broken_by_stable_key", [
            finding("f-b", "abandonment_checkout_errors", estimate_contract(100.0, 200.0, 300.0, n=240, minimum=15)),
            finding("f-a", "abandonment_shipping_cost_shock", estimate_contract(100.0, 200.0, 300.0, n=160, minimum=15)),
        ]),
        ("tie_on_low_broken_by_likely", [
            finding("f-a", "abandonment_checkout_errors", estimate_contract(100.0, 150.0, 300.0, n=240, minimum=15)),
            finding("f-b", "abandonment_shipping_cost_shock", estimate_contract(100.0, 250.0, 260.0, n=160, minimum=15)),
        ]),
        ("currencies_never_summed", [
            finding("f-usd", "abandoned_checkouts_open", recorded_money_contract(20.13)),
            finding("f-eur", "abandonment_out_of_stock_items",
                    recorded_money_contract(99.99, "recorded_out_of_stock_checkout_value_v1", currency="EUR")),
        ]),
        ("inactive_and_invalid_are_not_counted", [
            finding("f-cleared", "abandoned_checkouts_open", recorded_money_contract(500.0), status="cleared"),
            finding("f-dismissed", "unfulfilled_orders_backlog",
                    recorded_money_contract(80.0, "recorded_unfulfilled_order_value_v1", "recorded_order_value", "unfulfilled_order_value"),
                    status="dismissed"),
            finding("f-bad", "abandoned_checkouts_open", mutate(recorded_money_contract(900.0), ["money", "low"], 950.0)),
            finding("f-ok", "abandoned_checkouts_open", recorded_money_contract(20.13), status="acknowledged"),
        ]),
        ("two_stores_kept_apart", [
            finding("f-a", "abandoned_checkouts_open", recorded_money_contract(20.13), store=STORE_A),
            finding("f-b", "abandoned_checkouts_open", recorded_money_contract(30.0), store=STORE_B),
            finding("f-b2", "funnel_stage_rate_drop", estimate_contract(10.01, 20.02, 30.03, n=500, minimum=30), store=STORE_B),
        ]),
        ("cent_rounding_is_exact", [
            finding("f-1", "unfulfilled_orders_backlog",
                    recorded_money_contract(0.1, "recorded_unfulfilled_order_value_v1", "recorded_order_value", "unfulfilled_order_value")),
            finding("f-2", "refund_increase",
                    recorded_money_contract(0.2, "refund_excess_over_prior_window_v1", "recorded_refund_amount", "refund_excess")),
            finding("f-3", "abandoned_checkouts_open", recorded_money_contract(1234567.895)),
        ]),
        ("non_money_only", [finding("f-stock", "inventory_stockouts", non_money_contract())]),
        ("empty", []),
    ]

    prev = {"seen": 2, "windows": 3, "window": "utc_day", "basis": "detector_history", "lookback": 28,
            "first_seen": "2026-12-01", "last_seen": "2026-12-03", "seen_days": ["2026-12-01", "2026-12-03"]}
    recurrence_cases = [
        ("first_observation", None, recurrence("2026-12-04")),
        ("same_day_again", recurrence("2026-12-04"), recurrence("2026-12-04")),
        ("gap_day", prev, recurrence("2026-12-04")),
        ("old_days_drop_out", {**prev, "first_seen": "2026-10-01", "seen_days": ["2026-10-01", "2026-11-20", "2026-12-03"]},
         recurrence("2026-12-04")),
        ("garbage_history_ignored", {**prev, "first_seen": "not-a-day", "seen_days": ["2026-02-30", 7, "2026-12-02"]},
         recurrence("2026-12-04")),
        ("measured_recurrence_untouched", prev, {"seen": 3, "windows": 4, "window": "week", "basis": "measured_in_evidence"}),
        ("future_history_ignored", {**prev, "seen_days": ["2026-12-09"]}, recurrence("2026-12-04")),
    ]

    bounded_cases = [
        ("recorded_money", "abandoned_checkouts_open", money_det),
        ("estimate_money", "funnel_segment_conversion_gap", money_stat),
        ("non_money", "inventory_stockouts", non_money),
        ("invalid_is_dropped", "abandoned_checkouts_open", mutate(money_det, ["money", "low"], 99.0)),
    ]

    return {
        "contract_version": fc.CONTRACT_VERSION,
        "aggregate_method": fc.AGGREGATE_METHOD,
        "z": fc.Z_95,
        "wilson": [{"input": list(i), "expected": fc.wilson_interval(*i)} for i in wilson_inputs],
        "newcombe": [{"input": list(i), "expected": fc.newcombe_difference(*i)} for i in newcombe_inputs],
        "rate_ratio": [{"input": list(i), "expected": fc.rate_ratio_interval(*i)} for i in rate_inputs],
        "validate": [{"name": n, "type": t, "contract": c, "expected": fc.validate_contract(c, t)} for n, t, c in validate_cases],
        "money_at_risk": [{"name": n, "findings": f, "expected": fc.money_at_risk(f)} for n, f in aggregate_cases],
        "merge_recurrence": [{"name": n, "previous": p, "next": x, "expected": fc.merge_recurrence(p, x)}
                             for n, p, x in recurrence_cases],
        "bounded_contract": [{"name": n, "type": t, "contract": c, "expected": fc.bounded_contract(c, t)} for n, t, c in bounded_cases],
    }


def main():
    golden = build()
    OUT.write_text(json.dumps(golden, indent=1, sort_keys=False) + "\n")
    print(f"wrote {OUT.relative_to(ROOT.parent)}")


if __name__ == "__main__":
    main()
