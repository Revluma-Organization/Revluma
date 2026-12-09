"""Tests for Wave 1 & Wave 2 Rev Intelligence upgrades:

- ShopifyQL funnel & Web Pixel evidence (`funnel_evidence.py`)
- Discount drain & payment decline evidence (`commercial_leak_evidence.py`)
- Cross-boundary evidence validation, hybrid storefront/telemetry routing,
  storefront v2.1 diagnostics, remediation artifacts, and scan score deltas.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from rev_fakes import FakeDB
from src.agents import investigation, rev_agent
from src.agents.tools import catalog, run_tool
from src.intelligence.commercial_leak_evidence import retrieve_commercial_leak_evidence
from src.intelligence.evidence import (
    STATUS_AVAILABLE,
    STATUS_PARTIAL,
    evidence_context,
    validate_collection,
)
from src.intelligence.funnel_evidence import retrieve_funnel_evidence
from src.intelligence.storefront import (
    compose_review,
    detect_storefront_request,
    read_storefront,
    review_storefronts,
    run_storefront_diagnostics,
)
from src.intelligence.storefront.review import narrative_guardrail_errors
from src.intelligence.storefront.public_fetch import FetchResult

ORG = "11111111-1111-1111-1111-111111111111"
USER = "22222222-2222-2222-2222-222222222222"
STORE_ID = "33333333-3333-3333-3333-333333333333"
START = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)
END = datetime(2026, 11, 25, 0, 0, tzinfo=timezone.utc)
NOW = datetime(2026, 11, 25, 12, 0, tzinfo=timezone.utc)
COMP_START = datetime(2026, 11, 15, 0, 0, tzinfo=timezone.utc)
COMP_END = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)


def _store_db() -> FakeDB:
    return FakeDB().add("SELECT s.id FROM stores s", [{"id": STORE_ID}])


# ── Funnel & Web Pixel Evidence ──────────────────────────────────────────────

def test_funnel_evidence_retrieves_shopifyql_metrics_devices_and_comparison():
    call_idx = {"totals": 0}

    def match_totals(params: dict):
        call_idx["totals"] += 1
        if call_idx["totals"] == 1:
            return [{
                "sessions": 1000, "visitors": 850, "cart_sessions": 140,
                "checkout_sessions": 60, "completed_sessions": 25, "bounces": 410,
                "bounce_days": 5, "days_count": 5, "latest_day": END.date(),
                "weighted_seconds": 95000, "seconds_sessions": 1000,
            }]
        return [{
            "sessions": 800, "visitors": 680, "cart_sessions": 120,
            "checkout_sessions": 56, "completed_sessions": 28, "bounces": 300,
            "bounce_days": 5, "days_count": 5, "latest_day": COMP_END.date(),
            "weighted_seconds": 80000, "seconds_sessions": 800,
        }]

    db = _store_db()
    db.add("f.dimension = 'total'", match_totals)
    db.add("f.dimension IN ('device', 'landing_page'", [
        {"dimension": "device", "dimension_value": "mobile", "sessions": 720,
         "cart_sessions": 85, "checkout_sessions": 30, "completed_sessions": 10, "bounces": 330},
        {"dimension": "device", "dimension_value": "desktop", "sessions": 280,
         "cart_sessions": 55, "checkout_sessions": 30, "completed_sessions": 15, "bounces": 80},
        {"dimension": "landing_page", "dimension_value": "/products/glow-serum", "sessions": 420,
         "cart_sessions": 32, "checkout_sessions": 10, "completed_sessions": 3, "bounces": 210},
    ])
    db.add("FROM store_pixel_connections", [
        {"store_id": STORE_ID, "status": "active", "last_event_at": NOW, "enabled_at": START},
    ])
    db.add("FROM events e", [
        {"event_type": "page_viewed", "event_count": 640},
        {"event_type": "product_added_to_cart", "event_count": 90},
    ])

    with evidence_context(ORG, [STORE_ID]):
        res = retrieve_funnel_evidence(
            ORG, db, start=START, end=END, now=NOW,
            compare=True, comparison_start=COMP_START, comparison_end=COMP_END,
        )

    assert res["overall_status"] == STATUS_PARTIAL  # events table items stay partial (consented floor)
    by_metric = {i["metric"]: i for i in res["items"]}
    assert by_metric["funnel_sessions"]["value"] == 1000
    assert by_metric["funnel_add_to_cart_rate"]["value"] == 0.14
    assert by_metric["funnel_checkout_completion_rate"]["value"] == 0.4167
    assert by_metric["funnel_device_breakdown"]["value"][0]["segment"] == "mobile"
    assert by_metric["funnel_landing_page_bottlenecks"]["value"][0]["segment"] == "/products/glow-serum"
    assert by_metric["pixel_connection_health"]["value"][0]["status"] == "active"
    assert res["comparison"] is not None
    assert len(res["comparison"]["changes"]) == 5
    assert validate_collection(res["items"] + res["comparison_items"]) == []


def test_funnel_evidence_never_fabricates_zero_on_empty_snapshots():
    db = _store_db()
    with evidence_context(ORG, [STORE_ID]):
        res = retrieve_funnel_evidence(ORG, db, start=START, end=END, now=NOW)
    assert res["items"] == []
    assert any("unavailable or not yet synced" in lim for lim in res["limitations"])


# ── Commercial Leak Evidence (Discounts & Gateway Declines) ──────────────────

def test_commercial_leak_evidence_separates_currencies_and_strips_pii():
    db = _store_db()
    db.add("FROM intelligence_order_coverage", [{"coverage_start": COMP_START, "coverage_end": END}])
    db.add("UPPER(TRIM(o.coupon_code))", [
        {"currency": "USD", "coupon_code": "VIP20", "order_count": 22, "discount_total": Decimal("880.00")},
    ])
    db.add("COALESCE(SUM(o.discount_amount), 0) AS discount_total", lambda p: [
        {"currency": "USD", "total_orders": 100, "discounted_orders": 35,
         "discount_total": Decimal("1250.50"), "net_total": Decimal("8750.00"), "subtotal_total": Decimal("9200.00")},
        {"currency": "EUR", "total_orders": 20, "discounted_orders": 4,
         "discount_total": Decimal("180.00"), "net_total": Decimal("1900.00"), "subtotal_total": Decimal("2000.00")},
    ] if p.get("start") == START else [
        {"currency": "USD", "total_orders": 90, "discounted_orders": 25, "discount_total": Decimal("900.00")},
    ])
    db.add("COALESCE(SUM(t.amount) FILTER", [
        {"currency": "USD", "attempts": 115, "failed_attempts": 12, "failed_amount": Decimal("1440.00")},
    ])
    db.add("COALESCE(t.gateway, 'unknown') AS gateway", [
        {"gateway": "shopify_payments", "error_code": "card_declined", "currency": "USD", "decline_count": 9},
    ])

    with evidence_context(ORG, [STORE_ID]):
        res = retrieve_commercial_leak_evidence(ORG, db, start=START, end=END, now=NOW, compare=True)

    usd_items = [i for i in res["items"] if i.get("currency") == "USD"]
    eur_items = [i for i in res["items"] if i.get("currency") == "EUR"]
    assert any(i["metric"] == "discount_drain_amount" and i["value"] == "1250.50" for i in usd_items)
    assert any(i["metric"] == "discount_drain_amount" and i["value"] == "180.00" for i in eur_items)
    assert any(i["metric"] == "payment_failure_rate" and i["value"] == 0.1043 for i in usd_items)
    declines = next(i for i in res["items"] if i["metric"] == "top_payment_decline_reasons")
    assert declines["value"][0]["error_code"] == "card_declined"
    assert validate_collection(res["items"] + res["comparison_items"]) == []

    # Verify PII never leaks and tool runner accepts both new tools.
    serialized = json.dumps(res)
    assert "@" not in serialized and "customer_email" not in serialized

    spec_names = {entry["name"] for entry in catalog()}
    assert "funnel_observations" in spec_names
    assert "commercial_leak_observations" in spec_names
    tr = run_tool("commercial_leak_observations", ORG, db, {"start": START.isoformat(), "end": END.isoformat()}, now=NOW)
    assert tr.status == STATUS_AVAILABLE
    assert validate_collection(tr.items) == []


# ── Hybrid Routing & Device Unknown Conditional Suppression ──────────────────

def test_hybrid_conversion_plus_storefront_routes_through_investigation():
    # Pure cart AJAX diagnostic keeps storefront shortcut.
    assert detect_storefront_request("Check my storefront cart AJAX and llms.txt") == {"kind": "own", "urls": [], "compare_with_own": False, "needs_link": False}
    # Combining store conversion metrics + storefront diagnostics stays on full investigation path.
    assert detect_storefront_request("Why did my checkout conversion drop? Scan my storefront too") is None


def test_unknowns_suppress_missing_device_caveat_when_funnel_device_present():
    items = [{
        "id": "ev-111111111111111111111111",
        "metric": "funnel_device_breakdown",
        "status": STATUS_AVAILABLE,
        "value": [{"segment": "mobile", "sessions": 500, "session_conversion_rate": 0.012}],
    }]
    unknowns_with = investigation._unknowns(items, investigation.INTENT_CHECKOUT, "mobile", None, {"timezone_verified": True, "currencies": ["USD"]})
    assert not any("Device-level segmentation" in u for u in unknowns_with)

    unknowns_without = investigation._unknowns([], investigation.INTENT_CHECKOUT, "mobile", None, {"timezone_verified": True, "currencies": ["USD"]})
    assert any("Device-level segmentation" in u for u in unknowns_without)


# ── Storefront Diagnostics v2.1: Pixels, CLS, Metadata & Remediation Plan ────

def test_diagnostics_v2_1_detects_duplicate_pixels_cls_metadata_and_builds_remediation_plan():
    origin = "https://glowlab.example.com"
    heavy_imgs = "".join(f'<img src="https://cdn.shopify.com/p{i}.jpg" alt="P{i}">' for i in range(6))
    heavy_css = "".join(f'<link rel="stylesheet" href="https://cdn.shopify.com/style{i}.css">' for i in range(6))
    html = (
        "<!doctype html><html><head><title>Glow Lab</title>"
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        '<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">'
        f"{heavy_css}"
        "<script>fbq('init','111111111111');fbq('init','222222222222');</script>"
        '<script type="application/ld+json">{broken json!</script>'
        "</head><body class='shopify-section'>"
        + ("<!-- pad -->" * 600)
        + heavy_imgs
        + '<a href="/collections/missing-drop">Missing Drop</a></body></html>'
    )
    products = [{
        "id": 101,
        "handle": "serum",
        "title": "Glow Serum",
        "body_html": "<p>Brightening vitamin C daily hydrating facial serum for radiant skin.</p>",
        "images": [{"src": "https://cdn.shopify.com/serum.jpg"}],
        "variants": [{"id": 55501, "title": "30ml", "price": "44.00", "available": True}],
    }]

    def req(method, url, **kwargs):
        if "missing-drop" in url:
            return FetchResult(url=url, status=404, headers={}, body=b"Not Found")
        if method == "POST" and url.endswith("/cart/add.js"):
            return FetchResult(url=url, status=200, headers={"content-type": "application/json"}, body=b'{"id":55501}')
        if url.endswith("/cart.js"):
            return FetchResult(url=url, status=200, headers={"content-type": "application/json"}, body=b'{"item_count":1}')
        if method == "POST" and url.endswith("/cart/clear.js"):
            return FetchResult(url=url, status=200, headers={"content-type": "application/json"}, body=b'{"item_count":0}')
        if url.endswith("/checkout"):
            return FetchResult(url=url, status=302, headers={"location": "https://checkout.shopify.com/c"}, body=b"")
        if url.endswith("/llms.txt"):
            return FetchResult(url=url, status=404, headers={}, body=b"")
        if url.endswith("/robots.txt"):
            return FetchResult(url=url, status=200, headers={"content-type": "text/plain"}, body=b"User-agent: *\nAllow: /\n")
        if url == f"{origin}/":
            return FetchResult(url=url, status=200, headers={"content-type": "text/html"}, body=html.encode())
        if "/products.json" in url:
            return FetchResult(url=url, status=200, headers={"content-type": "application/json"}, body=json.dumps({"products": products}).encode())
        if url.endswith("/policies/shipping-policy") or url.endswith("/policies/privacy-policy") or url.endswith("/policies/refund-policy"):
            return FetchResult(url=url, status=200, headers={"content-type": "text/html"}, body=b"<html><body>" + b"Policy terms " * 30 + b"</body></html>")
        return FetchResult(url=url, status=404, headers={}, body=b"")

    snap = read_storefront(origin, get=lambda u, **kw: req("GET", u, **kw))
    report = run_storefront_diagnostics(snap, get=lambda u, **kw: req("GET", u, **kw), request=req)
    assert report is not None
    checks = {c["id"]: c for c in report["checks"]}
    assert checks["duplicate_ad_pixels"]["status"] == "warning"
    assert checks["cls_render_hygiene"]["status"] == "warning"
    assert checks["structured_social_metadata"]["status"] == "warning"

    # Standardized telemetry keys match Dashboard & rev_agent contracts.
    assert "async_load_count" in report["diagnostics"]["ghost_scripts"]
    assert "dead_hosts" in report["diagnostics"]["ghost_scripts"]
    assert "checked_count" in report["diagnostics"]["crawler"]

    plan = report["remediation_plan"]
    assert plan["items"]
    assert "/collections/missing-drop,/collections/all" in plan["artifacts"]["redirects_csv"]
    assert "Glow Serum" in plan["artifacts"]["llms_txt_draft"]
    assert '"@type": "Product"' in plan["artifacts"]["product_json_ld_snippet"]

    output = review_storefronts([("yours", origin)], kind="own", get=lambda u, **kw: req("GET", u, **kw), request=req)
    markdown = compose_review(output)
    assert "Priority remediation plan:" in markdown
    assert not narrative_guardrail_errors(markdown)


def test_previous_storefront_scan_delta_computes_org_scoped_score_change():
    prev_scan = {
        "scan_id": "glowlab-prev0001",
        "scanned_at": "2026-11-20T10:00:00Z",
        "score": 68,
        "store": {"domain": "glowlab.example.com"},
        "checks": [
            {"id": "broken_internal_links", "status": "critical", "title": "2 routes returned 404"},
            {"id": "ai_readability", "status": "warning", "title": "No /llms.txt found"},
        ],
    }
    curr_scan = {
        "scan_id": "glowlab-curr0002",
        "score": 88,
        "store": {"domain": "glowlab.example.com"},
        "checks": [
            {"id": "broken_internal_links", "status": "pass", "title": "All routes healthy"},
            {"id": "ai_readability", "status": "warning", "title": "No /llms.txt found"},
        ],
    }
    db = FakeDB().add("FROM conversation_messages", [
        {"content": json.dumps({"storefront_review": {"scan_v2": prev_scan}}), "created_at": START},
    ])
    delta = investigation._previous_storefront_scan_delta(ORG, "www.glowlab.example.com", curr_scan, db)
    assert delta is not None
    assert delta["previous_score"] == 68
    assert delta["score_delta"] == 20
    assert delta["resolved_checks"] == ["2 routes returned 404"]
    assert delta["new_issues"] == []
