"""Tests for rev_agent scan_storefront tool, investigation attachment, and live voice setup."""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from rev_fakes import FakeDB
from src.agents import investigation, rev_agent, rev_live, rev_system_prompt


def _fake_scan_report(domain: str = "glowlab.example.com", score: int = 86) -> dict:
    return {
        "version": 2,
        "scan_id": "glowlab-1234abcd",
        "share_url": "https://getrevluma.com/scan/glowlab-1234abcd",
        "og_image_url": "https://getrevluma.com/api/v1/public/store-scan/glowlab-1234abcd/og",
        "scanned_at": "2026-12-03T12:00:00+00:00",
        "is_sample": False,
        "persisted": False,
        "store": {
            "domain": domain,
            "origin": f"https://{domain}",
            "title": "Glow Lab",
            "is_shopify": True,
            "currency": "USD",
            "country": "US",
            "ttfb_ms": 210,
        },
        "score": score,
        "score_band": "healthy" if score >= 85 else "needs_attention",
        "pillars": {
            "checkout_cart": 100,
            "speed_scripts": 86,
            "links_traffic": 100,
            "catalog_margin": 80,
            "trust_ai": 86,
        },
        "summary": {"critical": 0, "warning": 2, "pass": 6, "skipped": 0, "total_checks": 8},
        "diagnostics": {
            "cart_probe": {"status": "verified", "add_status": 200, "cart_status": 200,
                           "cart_item_count": 1, "checkout_handoff_status": 302},
            "ghost_scripts": {"external_hosts": 2, "head_blocking_count": 0, "async_load_count": 1, "dead_hosts": 0},
            "crawler": {"checked_count": 5, "broken_count": 0},
            "pdp_audit": {"handle": "classic-tee", "has_buy_button": True, "has_express_wallet": True},
            "ai_readability": {"llms_txt_status": 404, "llms_txt_customized": False, "robots_ai_allowed": True},
        },
        "checks": [
            {
                "id": "ai_readability",
                "pillar": "trust_ai",
                "category": "Trust & AI Readiness",
                "status": "warning",
                "title": "No custom /llms.txt file found",
                "detail": "Add a concise /llms.txt catalog guide.",
                "evidence_items": ["https://glowlab.example.com/llms.txt"],
                "proof_receipt": "GET /llms.txt returned HTTP 404",
                "fix_hint": "Publish /llms.txt at the domain root.",
            },
        ],
    }


def _scripted_provider(turns: list[dict]):
    iterator = iter(turns)

    def _request(**kwargs):
        return next(iterator)

    return _request


def test_select_tool_exposure_includes_scan_storefront_when_permit_web():
    exposed = rev_agent.select_tool_exposure(
        intent="checkout_investigation",
        plan_tools=["store_health", "checkout_observations"],
        available={"checkout_observations", "cart_observations"},
        permit_web=True,
    )
    assert rev_agent.SCAN_TOOL in exposed
    assert rev_agent.WEB_TOOL in exposed
    assert rev_agent.BROWSE_TOOL in exposed


def test_agent_calls_scan_storefront_and_captures_scan_v2(monkeypatch):
    monkeypatch.setattr(
        rev_agent,
        "_execute_storefront_scan",
        lambda origin, own_site=False: {
            "status": "ok",
            "url": origin,
            "title": "Glow Lab",
            "own_site": own_site,
            "report": _fake_scan_report(origin.removeprefix("https://"), 88),
        },
    )
    calls: list[dict] = []

    def scripted_turn(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            return {
                "assistant": {"role": "assistant", "content": []},
                "tool_calls": [{"id": "c1", "name": "scan_storefront", "arguments": {"target": "own", "reason": "check checkout cart"}}],
                "usage": {"input_tokens": 200, "output_tokens": 50},
                "provider": "anthropic", "model": "claude-test", "input_tokens": 200, "output_tokens": 50,
            }
        tool_result = json.loads(kwargs["messages"][-1]["content"][0]["content"])
        fact_id = tool_result["score_fact_id"]
        return {
            "assistant": {"role": "assistant", "content": []},
            "tool_calls": [{
                "id": "c2",
                "name": "finish_answer",
                "arguments": {
                    "answer_markdown": "Your live storefront diagnostic scored **88** with Cart AJAX returning HTTP 200.",
                    "cited_evidence_ids": [fact_id],
                    "evidence_sufficiency": "sufficient",
                },
            }],
            "usage": {"input_tokens": 240, "output_tokens": 60},
            "provider": "anthropic", "model": "claude-test", "input_tokens": 240, "output_tokens": 60,
        }

    monkeypatch.setattr(rev_agent.agent_gateway, "chat", scripted_turn)

    outcome = rev_agent.run_agent(
        objective={"intent": "checkout_investigation", "current_question": "Why did checkout conversion drop?",
                   "merchant_storefront": "glowlab.example.com"},
        exposed_tools=["scan_storefront"],
        execute_store_tool=lambda *_a, **_kw: {},
        remaining_seconds=lambda: 30.0,
        merchant_hosts=["glowlab.example.com"],
    )
    assert outcome["status"] == "completed"
    assert len(outcome["storefront_scans"]) == 1
    assert outcome["storefront_scans"][0]["score"] == 88
    assert outcome["trace"]["store_scans"] == 1
    assert any(call.get("tool") == "scan_storefront" and call.get("status") == "completed"
               for call in outcome["trace"]["tool_calls"])


def test_agent_rejects_private_scan_targets_and_missing_own_store(monkeypatch):
    monkeypatch.setattr(
        rev_agent.agent_gateway,
        "chat",
        _scripted_provider([
            {
                "assistant": {"role": "assistant", "content": []},
                "tool_calls": [
                    {"id": "c1", "name": "scan_storefront", "arguments": {"target": "own"}},
                    {"id": "c2", "name": "scan_storefront", "arguments": {"target": "https://127.0.0.1/admin"}},
                ],
                "usage": {"input_tokens": 100, "output_tokens": 40},
                "provider": "anthropic", "model": "claude-test", "input_tokens": 100, "output_tokens": 40,
            },
            {
                "assistant": {"role": "assistant", "content": []},
                "tool_calls": [{
                    "id": "c3", "name": "finish_answer",
                    "arguments": {
                        "answer_markdown": "Could not run storefront scan.",
                        "cited_evidence_ids": [],
                        "evidence_sufficiency": "insufficient",
                    },
                }],
                "usage": {"input_tokens": 100, "output_tokens": 40},
                "provider": "anthropic", "model": "claude-test", "input_tokens": 100, "output_tokens": 40,
            },
        ]),
    )
    outcome = rev_agent.run_agent(
        objective={"intent": "checkout_investigation", "current_question": "Scan my site"},
        exposed_tools=["scan_storefront"],
        execute_store_tool=lambda *_a, **_kw: {},
        remaining_seconds=lambda: 30.0,
        merchant_hosts=[],
    )
    assert outcome["status"] == "completed"
    assert outcome["storefront_scans"] == []
    rejected = [c for c in outcome["trace"]["tool_calls"] if c.get("tool") == "scan_storefront"]
    assert len(rejected) == 2 and all(c["status"] == "rejected_url" for c in rejected)


def test_live_and_system_prompt_include_v2_storefront_capabilities():
    setup = rev_live.build_live_setup(store_name="Glow Lab", merchant_name="Ada")
    vocab = setup["inputAudioTranscription"]["customVocabulary"]
    assert "llms.txt" in vocab and "ScriptTag" in vocab and "AJAX" in vocab
    instr = setup["systemInstruction"]["parts"][0]["text"]
    assert "ask_rev" in instr and "storefront" in instr.lower()
    assert "/llms.txt" in rev_system_prompt.REV_SYSTEM_PROMPT
    assert "TOOL_STEP_LABELS" in dir(investigation) and "scan_storefront" in investigation.TOOL_STEP_LABELS


def test_agent_storefront_scan_attaches_to_investigation_result(monkeypatch):
    from src.agents.tools import ToolResult

    monkeypatch.setattr(rev_agent, "run_agent", lambda **_kw: {
        "status": "completed",
        "results": [
            ToolResult("store_health", "available", items=[{"id": "ev_h", "metric": "connected_store_count", "value": 1, "unit": "count", "status": "available", "source": "stores"}]),
            ToolResult("checkout_observations", "available", items=[{"id": "ev_c", "metric": "recorded_checkout_count", "label": "Checkouts", "value": 40, "unit": "count", "status": "available", "source": "checkouts"}]),
        ],
        "answer": None,
        "clarification": None,
        "calculations": [],
        "web_sources": [],
        "storefront_scans": [_fake_scan_report("glowlab.example.com", 84)],
        "ledger_numbers": set(),
        "ledger_ids": set(),
        "knowledge_entries": {},
        "trace": {
            "contract_version": rev_agent.AGENT_CONTRACT_VERSION,
            "status": "completed",
            "model_directed": True,
            "iterations": 1,
            "calls": 1,
            "selected_tools": ["scan_storefront"],
            "tool_calls": [],
            "stop_reason": "finish_answer",
            "fallback_used": False,
        },
    })
    monkeypatch.setattr(investigation, "_compose_narrative", lambda **_kw: (_kw["deterministic"], None))
    db = FakeDB()
    db.add("FROM stores", [{"id": "s1", "platform": "shopify", "shop_domain": "glowlab.myshopify.com",
                            "status": "active", "connection_status": "connected", "sync_status": "complete"}])
    db.add("LEFT JOIN store_profiles sp", [{"shop_domain": "glowlab.myshopify.com", "primary_domain_host": "glowlab.example.com"}])

    res = investigation.run_investigation(
        "11111111-1111-1111-1111-111111111111",
        "22222222-2222-2222-2222-222222222222",
        "Why did checkout conversion drop this week?",
        db=db,
        persist=False,
    )
    assert "storefront_review" in res
    assert res["storefront_review"]["scan_v2"]["score"] == 84
    assert res["storefront_review"]["scan_v2"]["pillars"]["checkout_cart"] == 100

