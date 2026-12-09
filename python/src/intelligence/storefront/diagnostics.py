"""Deep storefront technical diagnostics (v2 5-pillar audit) for Rev Intelligence.

Executes public, non-destructive HTTP diagnostics on top of a StorefrontSnapshot:
1. Live anonymous cart AJAX & checkout handoff probe (/cart/add.js -> /cart.js -> /checkout -> /cart/clear.js)
   using a strict origin-scoped ephemeral cookie jar.
2. Legacy ScriptTag (window.asyncLoad) & 30+ app/pixel vendor signatures + dead external script checks.
3. Mobile performance & rendering hygiene (synchronous <head> scripts, hero loading="lazy", zoom locks, TTFB).
4. Ad-click destination & link health crawl (/sitemap.xml + homepage links -> 404/5xx checks).
5. PDP UX, express wallets, JSON-LD price parity & catalog/promo hygiene.
6. AI shopping visibility (/llms.txt custom vs boilerplate, /robots.txt AI bots) & trust policies.

All wording complies strictly with Rev's claim & epistemic guardrails: findings report
directly observed technical facts and non-causal risk posture only.
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import re
import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable
from urllib.parse import urljoin, urlsplit

from .public_fetch import (
    FetchBlocked,
    FetchFailed,
    FetchResult,
    ScopedCookieJar,
    public_get,
    public_request,
)
from .reader import StorefrontSnapshot, clean_text, html_words

PUBLIC_SCAN_BASE_URL = (os.getenv("PUBLIC_SCAN_BASE_URL") or "https://getrevluma.com/scan").rstrip("/")

PILLAR_WEIGHTS: dict[str, float] = {
    "checkout_cart": 0.28,
    "speed_scripts": 0.22,
    "links_traffic": 0.18,
    "catalog_margin": 0.18,
    "trust_ai": 0.14,
}

# Vendor fingerprints aligned 1:1 with Backend/src/services/storefrontScanner/signatures.js
APP_SCRIPT_SIGNATURES: tuple[dict[str, Any], ...] = (
    {"match": re.compile(r"(?:^|\.)privy\.(?:io|com)$", re.I), "vendor": "Privy", "category": "Popups & Email", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)(?:sumo|sumome)\.com$", re.I), "vendor": "Sumo / BDOW!", "category": "Popups & Bars", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)(?:justuno\.com|jst\.ai)$", re.I), "vendor": "Justuno", "category": "Popups & Offers", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)optinmonster\.com$", re.I), "vendor": "OptinMonster", "category": "Popups & Offers", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)(?:fomo\.com|nudgify\.com|hextom\.com)$", re.I), "vendor": "Social Proof / Bars", "category": "Popups & Urgency", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)yotpo\.com$", re.I), "vendor": "Yotpo", "category": "Reviews & UGC", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)stamped\.io$", re.I), "vendor": "Stamped.io", "category": "Reviews & UGC", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)loox\.(?:io|com)|looxcdn\.com$", re.I), "vendor": "Loox", "category": "Photo Reviews", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)judge\.me$", re.I), "vendor": "Judge.me", "category": "Reviews", "legacy_risk": "low", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)okendo\.io$", re.I), "vendor": "Okendo", "category": "Reviews", "legacy_risk": "low", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)junip\.co$", re.I), "vendor": "Junip", "category": "Reviews", "legacy_risk": "low", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)klaviyo\.com$", re.I), "vendor": "Klaviyo", "category": "Email & SMS", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)attn\.tv$", re.I), "vendor": "Attentive", "category": "SMS Marketing", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)postscript\.io$", re.I), "vendor": "Postscript", "category": "SMS Marketing", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)omnisend\.com$", re.I), "vendor": "Omnisend", "category": "Email & SMS", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)gorgias\.chat$", re.I), "vendor": "Gorgias", "category": "Live Chat & Support", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)tidio\.co$", re.I), "vendor": "Tidio", "category": "Live Chat", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)intercom(?:cdn)?\.(?:io|com)$", re.I), "vendor": "Intercom", "category": "Live Chat", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)driftt\.com$", re.I), "vendor": "Drift", "category": "Live Chat", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)zendesk\.com|zdassets\.com$", re.I), "vendor": "Zendesk", "category": "Support Widget", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"d10lpsik1i8c69\.cloudfront\.net$|luckyorange\.com$", re.I), "vendor": "Lucky Orange", "category": "Heatmaps & Replay", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)hotjar\.com$", re.I), "vendor": "Hotjar", "category": "Heatmaps & Replay", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)clarity\.ms$", re.I), "vendor": "Microsoft Clarity", "category": "Heatmaps & Replay", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)optimizely\.com$", re.I), "vendor": "Optimizely", "category": "A/B Testing", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)visualwebsiteoptimizer\.com$", re.I), "vendor": "VWO", "category": "A/B Testing", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)convertexperiments\.com$", re.I), "vendor": "Convert.com", "category": "A/B Testing", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)(?:smile\.io|sweettooth\.io)$", re.I), "vendor": "Smile.io", "category": "Loyalty & Rewards", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)loyaltylion\.net$", re.I), "vendor": "LoyaltyLion", "category": "Loyalty & Rewards", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)rechargeapps\.com$", re.I), "vendor": "Recharge", "category": "Subscriptions", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)rebuyengine\.com$", re.I), "vendor": "Rebuy", "category": "Cart & Upsell", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)(?:boldapps\.net|boldcommerce\.com)$", re.I), "vendor": "Bold Commerce", "category": "Upsell & Bundles", "legacy_risk": "high", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)zipify\.com$", re.I), "vendor": "Zipify", "category": "Upsells & Funnels", "legacy_risk": "medium", "is_ad_pixel": False},
    {"match": re.compile(r"(?:^|\.)aftership\.com$", re.I), "vendor": "AfterShip", "category": "Order Tracking", "legacy_risk": "low", "is_ad_pixel": False},
    {"match": re.compile(r"connect\.facebook\.net$", re.I), "vendor": "Meta Pixel", "category": "Ad Pixel", "legacy_risk": "low", "is_ad_pixel": True},
    {"match": re.compile(r"analytics\.tiktok\.com$", re.I), "vendor": "TikTok Pixel", "category": "Ad Pixel", "legacy_risk": "low", "is_ad_pixel": True},
    {"match": re.compile(r"(?:^|\.)googletagmanager\.com$", re.I), "vendor": "Google Tag Manager", "category": "Tag Manager", "legacy_risk": "low", "is_ad_pixel": True},
    {"match": re.compile(r"(?:^|\.)pinimg\.com$", re.I), "vendor": "Pinterest Tag", "category": "Ad Pixel", "legacy_risk": "low", "is_ad_pixel": True},
    {"match": re.compile(r"(?:^|\.)sc-static\.net$", re.I), "vendor": "Snap Pixel", "category": "Ad Pixel", "legacy_risk": "low", "is_ad_pixel": True},
)

_AI_BOTS = ("GPTBot", "ClaudeBot", "PerplexityBot", "OAI-SearchBot", "Google-Extended")


def build_scan_id(hostname: str) -> str:
    base = re.sub(r"^www\.", "", str(hostname or "store").lower())
    base = re.sub(r"\.myshopify\.com$", "", base)
    base = re.sub(r"[^a-z0-9-]+", "-", base.split(".")[0]).strip("-")[:26] or "store"
    return f"{base}-{secrets.token_hex(4)}"


def match_app_signature(hostname: str) -> dict[str, Any] | None:
    lower = str(hostname or "").lower()
    for sig in APP_SCRIPT_SIGNATURES:
        if sig["match"].search(lower):
            return sig
    return None


def is_shopify_first_party_host(host: str, own_host: str) -> bool:
    h = str(host or "").lower()
    own = str(own_host or "").lower()
    if not h or h == own or (own and h.endswith("." + own)):
        return True
    return (
        h == "cdn.shopify.com"
        or h.endswith(".shopify.com")
        or h.endswith(".shopifycdn.com")
        or h == "shop.app"
        or h.endswith(".shop.app")
    )


def parse_async_load_urls(html: str) -> list[str]:
    source = str(html or "")
    match = re.search(
        r"(?:function\s+asyncLoad\s*\(\)|asyncLoad\s*=\s*function\s*\(\))\s*\{[\s\S]{0,6000}?var\s+urls\s*=\s*\[([\s\S]{0,4000}?)\]",
        source,
        re.I,
    )
    if not match:
        return []
    urls: list[str] = []
    seen: set[str] = set()
    for m in re.finditer(r"[\"']((?:https?:)?(?:\\\/|/){2}[^\"'\s]+)[\"']", match.group(1), re.I):
        clean = m.group(1).replace("\\/", "/")
        if clean.startswith("//"):
            clean = "https:" + clean
        if clean not in seen:
            seen.add(clean)
            urls.append(clean)
        if len(urls) >= 30:
            break
    return urls


def extract_script_records(html: str, own_host: str) -> dict[str, Any]:
    source = str(html or "")
    by_host: dict[str, dict[str, Any]] = {}
    origin = f"https://{own_host}"
    for m in re.finditer(r"<script\b([^>]*)>", source, re.I):
        attrs = m.group(1) or ""
        src_m = re.search(r"\bsrc\s*=\s*[\"']([^\"']+)[\"']", attrs, re.I)
        if not src_m:
            continue
        raw_src = src_m.group(1).strip()
        if raw_src.startswith("//"):
            raw_src = "https:" + raw_src
        try:
            full = urljoin(origin, raw_src)
            parsed = urlsplit(full)
            h = (parsed.hostname or "").lower()
        except ValueError:
            continue
        if is_shopify_first_party_host(h, own_host):
            continue
        rec = by_host.setdefault(h, {"host": h, "count": 0, "sample_url": full})
        rec["count"] += 1

    async_urls = parse_async_load_urls(source)
    async_hosts: set[str] = set()
    for raw_async in async_urls:
        try:
            parsed = urlsplit(raw_async)
            h = (parsed.hostname or "").lower()
        except ValueError:
            continue
        if not h:
            continue
        async_hosts.add(h)
        if is_shopify_first_party_host(h, own_host):
            continue
        rec = by_host.setdefault(h, {"host": h, "count": 0, "sample_url": raw_async})
        if rec["count"] == 0:
            rec["count"] = 1

    classified = []
    for rec in by_host.values():
        sig = match_app_signature(rec["host"])
        classified.append({
            "host": rec["host"],
            "count": rec["count"],
            "sample_url": rec.get("sample_url"),
            "vendor": sig["vendor"] if sig else None,
            "category": sig["category"] if sig else "Third-party script",
            "legacy_risk": sig["legacy_risk"] if sig else "unknown",
            "is_ad_pixel": sig["is_ad_pixel"] if sig else False,
            "in_async_load": rec["host"] in async_hosts,
        })
    return {"async_load_urls": async_urls, "scripts": classified}


def analyze_head_and_media(html: str, own_host: str, *, ttfb_ms: int = 0) -> dict[str, Any]:
    source = str(html or "")
    head_m = re.search(r"<head\b[^>]*>([\s\S]*?)</head>", source, re.I)
    head_html = head_m.group(1) if head_m else source[:45000]
    origin = f"https://{own_host}"

    blocking: list[dict[str, str]] = []
    for m in re.finditer(r"<script\b([^>]*)>", head_html, re.I):
        attrs = m.group(1) or ""
        src_m = re.search(r"\bsrc\s*=\s*[\"']([^\"']+)[\"']", attrs, re.I)
        if not src_m:
            continue
        if re.search(r"\b(async|defer)\b", attrs, re.I) or re.search(r"\btype\s*=\s*[\"']module[\"']", attrs, re.I):
            continue
        raw_src = src_m.group(1).strip()
        if raw_src.startswith("//"):
            raw_src = "https:" + raw_src
        try:
            full = urljoin(origin, raw_src)
            parsed = urlsplit(full)
            host = (parsed.hostname or "").lower()
        except ValueError:
            continue
        if host == "cdn.shopify.com" and re.search(r"trekkie|storefront/load_feature", parsed.path, re.I):
            continue
        blocking.append({"host": host, "src": full[:140]})

    head_stylesheets = len(re.findall(r"<link\b[^>]*rel\s*=\s*[\"']stylesheet[\"'][^>]*>", head_html, re.I))
    uses_gfonts = bool(re.search(r"fonts\.googleapis\.com", head_html, re.I))
    has_gfonts_preconnect = bool(re.search(r"<link\b[^>]*rel\s*=\s*[\"']preconnect[\"'][^>]*fonts\.gstatic\.com", head_html, re.I))

    vp_m = (
        re.search(r"<meta\b[^>]*name\s*=\s*[\"']viewport[\"'][^>]*content\s*=\s*[\"']([^\"']*)[\"']", head_html, re.I)
        or re.search(r"<meta\b[^>]*content\s*=\s*[\"']([^\"']*)[\"'][^>]*name\s*=\s*[\"']viewport[\"']", head_html, re.I)
    )
    has_viewport = bool(vp_m or re.search(r"<meta[^>]+name\s*=\s*[\"']viewport[\"']", source, re.I))
    locks_zoom = bool(vp_m and re.search(r"(?:user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:\.0+)?(?:\D|$))", vp_m.group(1), re.I))

    body_m = re.search(r"<body\b[^>]*>([\s\S]*)", source, re.I)
    body_html = body_m.group(1) if body_m else source
    first_hero = None
    hero_lazy = False
    hero_no_priority = False
    images_checked = 0
    missing_dims = 0
    for tag in re.findall(r"<img\b[^>]*>", body_html, re.I)[:24]:
        src_m = re.search(r"\bsrc\s*=\s*[\"']([^\"']+)[\"']", tag, re.I) or re.search(r"\bdata-src\s*=\s*[\"']([^\"']+)[\"']", tag, re.I)
        src = src_m.group(1) if src_m else ""
        if not src or src.lower().startswith("data:image/svg"):
            continue
        w_m = re.search(r"\bwidth\s*=\s*[\"']?(\d+)", tag, re.I)
        h_m = re.search(r"\bheight\s*=\s*[\"']?(\d+)", tag, re.I)
        num_w = int(w_m.group(1)) if w_m else None
        tiny = (num_w is not None and num_w <= 96) or bool(re.search(r"logo|icon|favicon|badge|pixel", tag, re.I))
        images_checked += 1
        if not w_m or not h_m:
            missing_dims += 1
        if first_hero is None and not tiny:
            first_hero = src[:140]
            hero_lazy = bool(re.search(r"\bloading\s*=\s*[\"']lazy[\"']", tag, re.I))
            hero_no_priority = not bool(re.search(r"\bfetchpriority\s*=\s*[\"']high[\"']", tag, re.I))

    return {
        "ttfb_ms": int(ttfb_ms or 0),
        "html_kb": round(len(source.encode("utf-8")) / 1024),
        "head_blocking_scripts": blocking[:10],
        "head_blocking_script_count": len(blocking),
        "head_stylesheets": head_stylesheets,
        "missing_fonts_preconnect": uses_gfonts and not has_gfonts_preconnect,
        "has_viewport": has_viewport,
        "viewport_locks_zoom": locks_zoom,
        "hero_image_src": first_hero,
        "hero_lazy_loaded": hero_lazy,
        "hero_missing_fetchpriority": hero_no_priority,
        "images_checked": images_checked,
        "images_missing_dimensions": missing_dims,
    }


def parse_json_ld_blocks(html: str) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    for m in re.finditer(r"<script\b[^>]*type\s*=\s*[\"']application/ld\+json[\"'][^>]*>([\s\S]*?)</script>", str(html or ""), re.I):
        raw = (m.group(1) or "").strip()
        if not raw:
            continue
        try:
            parsed = json.loads(raw)
        except ValueError:
            blocks.append({"@type": "__INVALID_JSON__", "_parse_error": True})
            if len(blocks) >= 25:
                break
            continue

        def _push(node: Any) -> None:
            if not isinstance(node, dict):
                return
            graph = node.get("@graph")
            if isinstance(graph, list):
                for entry in graph:
                    _push(entry)
                return
            blocks.append(node)

        if isinstance(parsed, list):
            for entry in parsed:
                _push(entry)
        else:
            _push(parsed)
        if len(blocks) >= 25:
            break
    return blocks


def _ld_types(node: dict[str, Any]) -> list[str]:
    t = node.get("@type")
    if isinstance(t, list):
        return [str(entry) for entry in t]
    return [str(t)] if t else []


def analyze_pdp_html(pdp_html: str, pdp_url: str, product_json: dict[str, Any] | None = None) -> dict[str, Any]:
    source = str(pdp_html or "")
    form_m = re.search(r"<form\b[^>]*action\s*=\s*[\"'][^\"']*?/cart/add[^\"']*[\"'][^>]*>([\s\S]{0,20000}?)</form>", source, re.I)
    has_atc_form = bool(form_m)
    form_body = form_m.group(1) if form_m else ""
    has_variant_input = bool(re.search(r"\bname\s*=\s*[\"']id[\"']", form_body, re.I) or re.search(r"product-variant|variant-select", source, re.I))
    btn_m = re.search(r"<(?:button|input)\b[^>]*(?:type\s*=\s*[\"']submit[\"']|\bname\s*=\s*[\"']add[\"'])[^>]*>", form_body, re.I)
    btn_tag = btn_m.group(0) if btn_m else ""
    submit_disabled = bool(btn_tag and re.search(r"\bdisabled\b", btn_tag, re.I))

    has_visual_swatches = bool(
        re.search(r"<(?:fieldset|variant-radios|variant-selects)\b", source, re.I)
        or (re.search(r"<input\b[^>]*type\s*=\s*[\"']radio[\"']", source, re.I) and re.search(r"swatch|variant", source, re.I))
    )
    dropdown_only = bool(re.search(r"<select\b[^>]*name\s*=\s*[\"'](?:id|options\[)", source, re.I) and not has_visual_swatches)
    has_express_wallet = bool(
        re.search(
            r"<(?:shopify-accelerated-checkout|shopify-accelerated-checkout-cart|shop-pay-wallet-button|"
            r"shopify-apple-pay-button|shopify-google-pay-button|shopify-paypal-button|shopify-amazon-pay-button)\b",
            source, re.I,
        )
        or re.search(r"shopify-payment-button|additional-checkout-buttons", source, re.I)
    )
    has_shipping_reassurance = bool(
        re.search(r"(?:free shipping|ships?\s+(?:in|within)|delivery\s+(?:in|by|estimate)|arrives?\s+(?:in|by)|easy\s+returns|money[\s-]back|day\s+returns)", source, re.I)
    )

    ld_nodes = parse_json_ld_blocks(source)
    invalid_ld = any(n.get("_parse_error") for n in ld_nodes)
    prod_schema = next((n for n in ld_nodes if any(re.match(r"^Product$", t, re.I) for t in _ld_types(n))), None)

    schema_valid = False
    missing_fields: list[str] = []
    price_mismatch = False
    if prod_schema:
        offers_raw = prod_schema.get("offers")
        offer = offers_raw[0] if isinstance(offers_raw, list) and offers_raw else offers_raw
        if not isinstance(offer, dict):
            missing_fields.append("offers")
        else:
            price_val = offer.get("price") if offer.get("price") not in (None, "") else offer.get("lowPrice")
            if price_val in (None, ""):
                missing_fields.append("offers.price")
            if not offer.get("priceCurrency"):
                missing_fields.append("offers.priceCurrency")
            if not offer.get("availability"):
                missing_fields.append("offers.availability")
            variants = (product_json or {}).get("variants") if isinstance(product_json, dict) else None
            if isinstance(variants, list) and variants and price_val not in (None, ""):
                try:
                    expected_price = float(variants[0].get("price"))
                    schema_price = float(price_val)
                    if expected_price > 0 and abs(expected_price - schema_price) > 1.0:
                        price_mismatch = True
                except (TypeError, ValueError):
                    pass
        schema_valid = len(missing_fields) == 0 and not invalid_ld

    return {
        "url": pdp_url,
        "has_atc_form": has_atc_form,
        "has_variant_input": has_variant_input,
        "submit_button_found": bool(btn_tag),
        "submit_disabled_initially": submit_disabled,
        "has_visual_variant_controls": has_visual_swatches,
        "dropdown_only_variants": dropdown_only,
        "has_express_wallet": has_express_wallet,
        "has_shipping_reassurance": has_shipping_reassurance,
        "has_product_json_ld": bool(prod_schema),
        "product_json_ld_valid": schema_valid,
        "product_json_ld_missing": missing_fields,
        "product_json_ld_price_mismatch": price_mismatch,
        "invalid_json_ld": invalid_ld,
    }


def _parse_ai_robots(robots_text: str) -> dict[str, Any]:
    lines = [line.strip() for line in str(robots_text or "").splitlines()]
    current_agents: list[str] = []
    blocked_bots: list[str] = []
    allowed_bots: list[str] = []
    wildcard_disallow_all = False
    for raw_line in lines:
        line = raw_line.split("#", 1)[0].strip()
        if not line or ":" not in line:
            continue
        key, val = [p.strip() for p in line.split(":", 1)]
        kl = key.lower()
        if kl == "user-agent":
            if current_agents and any(a in _AI_BOTS for a in current_agents):
                pass
            current_agents = [val]
        elif kl == "disallow" and val == "/":
            for agent in current_agents:
                if agent == "*":
                    wildcard_disallow_all = True
                for bot in _AI_BOTS:
                    if bot.lower() == agent.lower() and bot not in blocked_bots:
                        blocked_bots.append(bot)
        elif kl == "allow" and val == "/":
            for agent in current_agents:
                for bot in _AI_BOTS:
                    if bot.lower() == agent.lower() and bot not in allowed_bots:
                        allowed_bots.append(bot)
    return {
        "wildcard_disallow_all": wildcard_disallow_all,
        "blocked_ai_bots": blocked_bots,
        "explicitly_allowed_ai_bots": allowed_bots,
    }


def analyze_structured_and_ai(*, home_html: str, pdp_audits: list[dict[str, Any]],
                              llms_res: FetchResult | None, robots_res: FetchResult | None) -> dict[str, Any]:
    source = str(home_html or "")
    home_nodes = parse_json_ld_blocks(source)
    has_org = any(any(re.match(r"^(Organization|Store|OnlineStore|LocalBusiness)$", t, re.I) for t in _ld_types(n)) for n in home_nodes)
    has_website = any(any(re.match(r"^WebSite$", t, re.I) for t in _ld_types(n)) for n in home_nodes)
    invalid_home = any(n.get("_parse_error") for n in home_nodes)

    has_canonical = bool(re.search(r"<link\b[^>]*rel\s*=\s*[\"']canonical[\"'][^>]*>", source, re.I))
    has_og_title = bool(re.search(r"<meta\b[^>]*property\s*=\s*[\"']og:title[\"'][^>]*content\s*=\s*[\"'][^\"']+[\"']", source, re.I))
    has_og_image = bool(re.search(r"<meta\b[^>]*property\s*=\s*[\"']og:image[\"'][^>]*content\s*=\s*[\"'][^\"']+[\"']", source, re.I))

    llms_text = llms_res.text().strip() if (llms_res is not None and 200 <= llms_res.status < 300) else ""
    llms_ok = len(llms_text) > 40
    llms_default_shopify = bool(
        llms_ok
        and len(llms_text) < 320
        and re.search(r"shopify", llms_text, re.I)
        and "/products/" not in llms_text.lower()
        and "/collections/" not in llms_text.lower()
    )

    robots_info = _parse_ai_robots(robots_res.text()) if (robots_res is not None and 200 <= robots_res.status < 300) else {
        "wildcard_disallow_all": False, "blocked_ai_bots": [], "explicitly_allowed_ai_bots": [],
    }

    return {
        "has_organization_schema": has_org,
        "has_website_schema": has_website,
        "has_product_schema": any(p.get("has_product_json_ld") for p in pdp_audits),
        "has_valid_product_schema": any(p.get("product_json_ld_valid") for p in pdp_audits),
        "has_price_mismatch_schema": any(p.get("product_json_ld_price_mismatch") for p in pdp_audits),
        "has_invalid_json_ld": invalid_home or any(p.get("invalid_json_ld") for p in pdp_audits),
        "has_canonical": has_canonical,
        "has_og_title": has_og_title,
        "has_og_image": has_og_image,
        "llms_txt_status": llms_res.status if llms_res is not None else None,
        "llms_txt_present": llms_ok,
        "llms_txt_customized": llms_ok and not llms_default_shopify,
        "robots_blocks_storefront": robots_info["wildcard_disallow_all"],
        "blocked_ai_bots": robots_info["blocked_ai_bots"],
    }


def _extract_currency_from_snapshot(snapshot: StorefrontSnapshot) -> str | None:
    return (snapshot.meta or {}).get("currency")


def pick_cart_probe_candidate(products: list[dict[str, Any]]) -> dict[str, Any] | None:
    candidates: list[dict[str, Any]] = []
    for prod in products or []:
        if not isinstance(prod, dict) or re.search(r"gift[\s-]*card", str(prod.get("title") or ""), re.I):
            continue
        for v in prod.get("variants") or []:
            if not isinstance(v, dict) or not v.get("id") or v.get("available") is False:
                continue
            try:
                price = float(v.get("price"))
            except (TypeError, ValueError):
                continue
            if price > 0:
                candidates.append({
                    "variant_id": int(v["id"]),
                    "product_id": prod.get("id"),
                    "product_title": str(prod.get("title") or prod.get("handle") or "Product"),
                    "product_handle": str(prod.get("handle") or ""),
                    "variant_title": str(v.get("title") or "Default Title"),
                    "price": price,
                })
    candidates.sort(key=lambda c: c["price"])
    return candidates[0] if candidates else None


def run_safe_cart_probe(origin: str, candidate: dict[str, Any] | None, *,
                        request_fn: Callable[..., FetchResult] | None) -> dict[str, Any]:
    """Run an ephemeral, non-destructive Shopify AJAX cart + checkout probe."""
    if request_fn is None:
        return {
            "status": "skipped",
            "reason": "POST transport was omitted in this read-only check.",
            "tested_variant_id": candidate["variant_id"] if candidate else None,
            "product_handle": candidate["product_handle"] if candidate else None,
            "add_status": None, "cart_verified": False, "cart_item_count": None,
            "checkout_handoff_status": None, "checkout_url_matched": False, "cleaned_up": False, "latency_ms": 0,
        }
    if not candidate:
        return {
            "status": "skipped",
            "reason": "No positive-price available catalog variant was exposed via /products.json.",
            "tested_variant_id": None, "product_handle": None, "add_status": None,
            "cart_verified": False, "cart_item_count": None, "checkout_handoff_status": None,
            "checkout_url_matched": False, "cleaned_up": False, "latency_ms": 0,
        }

    host = (urlsplit(origin).hostname or "").lower()
    jar = ScopedCookieJar(host)
    started = time.monotonic()

    try:
        add_res = request_fn(
            "POST", f"{origin}/cart/add.js",
            json_body={"items": [{"id": candidate["variant_id"], "quantity": 1}]},
            cookies=jar,
            headers={"Origin": origin, "Referer": f"{origin}/products/{candidate['product_handle']}",
                     "X-Requested-With": "XMLHttpRequest"},
            allow_redirects=False, timeout=4.5, max_bytes=150_000,
            accept="application/json, text/javascript, */*; q=0.01",
        )
    except (FetchBlocked, FetchFailed, Exception) as exc:
        return {
            "status": "error",
            "reason": f"Could not reach {origin}/cart/add.js ({type(exc).__name__}).",
            "tested_variant_id": candidate["variant_id"], "product_handle": candidate["product_handle"],
            "add_status": None, "cart_verified": False, "cart_item_count": None,
            "checkout_handoff_status": None, "checkout_url_matched": False, "cleaned_up": False,
            "latency_ms": int((time.monotonic() - started) * 1000),
        }

    add_text = add_res.text()
    add_json = None
    try:
        add_json = json.loads(add_text) if add_text else None
    except ValueError:
        add_json = None

    if add_res.status in (403, 429) or (200 <= add_res.status < 300 and add_json is None
                                      and re.search(r"<!doctype|<html|captcha|challenge", add_text, re.I)):
        return {
            "status": "bot_challenge",
            "reason": f"POST /cart/add.js returned HTTP {add_res.status} with a challenge or non-JSON body.",
            "tested_variant_id": candidate["variant_id"], "product_handle": candidate["product_handle"],
            "add_status": add_res.status, "cart_verified": False, "cart_item_count": None,
            "checkout_handoff_status": None, "checkout_url_matched": False, "cleaned_up": False,
            "latency_ms": int((time.monotonic() - started) * 1000),
        }

    if add_res.status == 422 or add_res.status >= 400:
        desc = (add_json or {}).get("description") or (add_json or {}).get("message") or f"HTTP {add_res.status}"
        req_plan = bool(re.search(r"selling[_\s-]*plan|subscription", str(desc), re.I))
        return {
            "status": "requires_selling_plan" if req_plan else "rejected_422",
            "reason": f"Live POST /cart/add.js rejected available variant {candidate['variant_id']} ({candidate['product_title']}): {clean_text(desc, 160)}.",
            "tested_variant_id": candidate["variant_id"], "product_handle": candidate["product_handle"],
            "add_status": add_res.status, "error_detail": clean_text(desc, 160),
            "cart_verified": False, "cart_item_count": None, "checkout_handoff_status": None,
            "checkout_url_matched": False, "cleaned_up": False,
            "latency_ms": int((time.monotonic() - started) * 1000),
        }

    cart_verified = False
    cart_count = None
    checkout_status = None
    checkout_matched = False
    cleaned_up = False
    jar.ingest_from_headers(add_res.headers, host)

    try:
        cart_res = request_fn(
            "GET", f"{origin}/cart.js", cookies=jar, headers={"Referer": f"{origin}/"},
            allow_redirects=False, timeout=4.0, max_bytes=150_000, accept="application/json",
        )
        if 200 <= cart_res.status < 300:
            cj = json.loads(cart_res.text() or "{}")
            cart_count = int(cj.get("item_count")) if cj.get("item_count") is not None else None
            cart_verified = cart_count is not None and cart_count >= 1
    except Exception:
        pass

    try:
        chk_res = request_fn(
            "GET", f"{origin}/checkout", cookies=jar, headers={"Referer": f"{origin}/cart"},
            allow_redirects=False, timeout=4.0, max_bytes=64_000, accept="text/html",
        )
        checkout_status = chk_res.status
        loc = str((chk_res.headers or {}).get("location") or "")
        checkout_matched = bool(re.search(r"/checkouts?/", loc, re.I) or 200 <= chk_res.status < 400)
    except Exception:
        pass

    try:
        clr_res = request_fn(
            "POST", f"{origin}/cart/clear.js", json_body={}, cookies=jar,
            headers={"Origin": origin}, allow_redirects=False, timeout=4.0, max_bytes=64_000,
            accept="application/json",
        )
        cleaned_up = 200 <= clr_res.status < 300
    except Exception:
        cleaned_up = False

    return {
        "status": "verified" if cart_verified else "stale_cart_state",
        "reason": (
            f"Verified live POST /cart/add.js ({add_res.status}), confirmed GET /cart.js item_count={cart_count}, "
            f"checked /checkout handoff ({checkout_status or 'n/a'}), and cleared ephemeral session cart."
            if cart_verified else
            "POST /cart/add.js returned HTTP 200, yet follow-up GET /cart.js reported item_count=0."
        ),
        "tested_variant_id": candidate["variant_id"], "product_handle": candidate["product_handle"],
        "add_status": add_res.status, "cart_verified": cart_verified, "cart_item_count": cart_count,
        "checkout_handoff_status": checkout_status, "checkout_url_matched": checkout_matched,
        "cleaned_up": cleaned_up, "latency_ms": int((time.monotonic() - started) * 1000),
    }


def extract_internal_links(html: str, base_origin: str, max_links: int = 16) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for m in re.finditer(r"href\s*=\s*[\"']([^\"'#]+)[\"']", str(html or ""), re.I):
        raw = m.group(1).strip()
        if not raw or raw.startswith(("mailto:", "tel:", "javascript:")):
            continue
        resolved = urljoin(base_origin + "/", raw)
        parts = urlsplit(resolved)
        if f"{parts.scheme}://{parts.netloc}".lower() != base_origin.lower():
            continue
        if re.match(r"^/(?:products|collections|pages)/[a-z0-9][a-z0-9-_]*", parts.path or "", re.I):
            canonical = f"{base_origin}{parts.path}"
            if canonical not in seen:
                seen.add(canonical)
                found.append(canonical)
        if len(found) >= max_links:
            break
    return found


def extract_xml_locs(xml_text: str, limit: int = 12) -> list[str]:
    return [m.group(1).strip() for m in re.finditer(r"<loc>\s*([^<\s]+)\s*</loc>", str(xml_text or ""), re.I)][:limit]


def detect_duplicate_ad_pixels(html: str) -> list[dict[str, Any]]:
    """Detect multiple distinct tracking pixel IDs firing on the same page."""
    source = str(html or "")
    findings: list[dict[str, Any]] = []

    meta_ids = list(dict.fromkeys(
        m.group(1) for m in re.finditer(r"fbq\(\s*['\"]init['\"]\s*,\s*['\"](\d{8,20})['\"]", source, re.I)
    ))
    if len(meta_ids) >= 2:
        findings.append({"vendor": "Meta Pixel", "ids": meta_ids[:4], "count": len(meta_ids)})

    ga_ids = list(dict.fromkeys(
        m.group(1).upper() for m in re.finditer(r"gtag\(\s*['\"]config['\"]\s*,\s*['\"](G-[A-Z0-9]{6,14})['\"]", source, re.I)
    ))
    if len(ga_ids) >= 2:
        findings.append({"vendor": "Google Analytics 4", "ids": ga_ids[:4], "count": len(ga_ids)})

    tt_ids = list(dict.fromkeys(
        m.group(1).upper() for m in re.finditer(r"ttq\.load\(\s*['\"]([A-Z0-9]{8,24})['\"]", source, re.I)
    ))
    if len(tt_ids) >= 2:
        findings.append({"vendor": "TikTok Pixel", "ids": tt_ids[:4], "count": len(tt_ids)})

    return findings


def _safe_host_list(scripts: list[dict[str, Any]]) -> list[str]:
    return [str(s.get("sample_url") or s.get("host") or "")[:180] for s in scripts if s.get("sample_url") or s.get("host")]


def build_remediation_plan(
    *,
    origin: str,
    title: str,
    currency: str | None,
    products: list[dict[str, Any]],
    checks: list[dict[str, Any]],
    dead_scripts: list[dict[str, Any]],
    async_urls: list[str],
    broken_links: list[dict[str, Any]],
    head_media: dict[str, Any],
    ai_audit: dict[str, Any],
    refund_ok: bool,
    shipping_ok: bool,
    privacy_ok: bool,
) -> dict[str, Any]:
    """Build store-verified, copy-ready remediation steps and Shopify artifacts."""
    flagged = [c for c in checks if c.get("status") in ("critical", "warning")]
    items: list[dict[str, Any]] = []
    artifacts: dict[str, str] = {}

    owner_map = {
        "cart_ajax_probe": "Shopify Theme / Cart Drawer & Inventory",
        "pdp_buy_box": "Shopify Theme -> Product Template (sections/main-product.liquid)",
        "pdp_conversion_ux": "Shopify Theme & Payments -> Shop Pay / Express Wallets",
        "ghost_app_scripts": "Shopify Theme -> layout/theme.liquid & ScriptTags",
        "third_party_script_load": "Shopify Theme -> layout/theme.liquid & App Embeds",
        "mobile_viewport": "Shopify Theme -> layout/theme.liquid (<head>)",
        "hero_lcp_lazy_load": "Shopify Theme -> Hero Banner Section Liquid",
        "cls_render_hygiene": "Shopify Theme -> Asset & Media Attributes",
        "ttfb_speed": "Shopify Theme -> Liquid Sections Optimization",
        "broken_internal_links": "Shopify Admin -> Content -> Menus & URL Redirects",
        "duplicate_ad_pixels": "Shopify Admin -> Customer Events & Sales Channels",
        "zero_price_variants": "Shopify Admin -> Products -> Variant Pricing",
        "thin_descriptions": "Shopify Admin -> Products -> Descriptions",
        "sold_out_catalog": "Shopify Admin -> Collections Sort Order",
        "broken_compare_at_price": "Shopify Admin -> Products -> Compare-at Price",
        "missing_images": "Shopify Admin -> Products -> Media",
        "stale_promo_banner": "Shopify Theme -> Announcement Bar Section",
        "missing_policies": "Shopify Admin -> Settings -> Policies",
        "ai_readability": "Shopify Theme & Custom /llms.txt + Product JSON-LD",
        "structured_social_metadata": "Shopify Theme -> snippets/meta-tags.liquid",
    }

    for idx, chk in enumerate(flagged[:6], start=1):
        cid = str(chk.get("id") or f"check_{idx}")
        artifact_key = None
        if cid == "broken_internal_links" and broken_links:
            artifact_key = "redirects_csv"
        elif cid == "ai_readability":
            if not ai_audit.get("llms_txt_customized"):
                artifact_key = "llms_txt_draft"
            elif not ai_audit.get("has_valid_product_schema") or ai_audit.get("has_price_mismatch_schema"):
                artifact_key = "product_json_ld_snippet"
        elif cid in ("ghost_app_scripts", "third_party_script_load", "hero_lcp_lazy_load", "cls_render_hygiene"):
            artifact_key = "theme_cleanup_patch"

        items.append({
            "rank": idx,
            "check_id": cid,
            "priority": "high" if chk.get("status") == "critical" else "medium",
            "pillar": chk.get("pillar"),
            "title": chk.get("title"),
            "surface": owner_map.get(cid, "Shopify Admin / Online Store Theme"),
            "fix": chk.get("fix_hint") or chk.get("detail"),
            "artifact_key": artifact_key,
        })

    if broken_links:
        csv_lines = ["Redirect from,Redirect to"]
        for b in broken_links[:25]:
            p = str(b.get("path") or "").strip()
            if p.startswith("/"):
                csv_lines.append(f"{p},/collections/all")
        if len(csv_lines) > 1:
            artifacts["redirects_csv"] = "\n".join(csv_lines)

    if not ai_audit.get("llms_txt_customized"):
        clean_title = clean_text(title, 80) or origin.removeprefix("https://")
        llms_lines = [
            f"# {clean_title}",
            "",
            f"> Storefront catalog and shopping policies at {origin}",
            "",
            "## Key Storefront Pages",
            f"- Storefront Home: {origin}/",
            f"- All Products: {origin}/collections/all",
        ]
        if refund_ok:
            llms_lines.append(f"- Returns & Refunds: {origin}/policies/refund-policy")
        if shipping_ok:
            llms_lines.append(f"- Shipping Information: {origin}/policies/shipping-policy")
        if privacy_ok:
            llms_lines.append(f"- Privacy Policy: {origin}/policies/privacy-policy")

        in_stock = [
            p for p in products
            if isinstance(p, dict) and p.get("handle")
            and any(v.get("available") is True for v in (p.get("variants") or []) if isinstance(v, dict))
        ][:8]
        if in_stock:
            llms_lines.extend(["", "## Featured Available Products"])
            cur = f"{currency} " if currency else ""
            for p in in_stock:
                avail_prices = [float(v["price"]) for v in (p.get("variants") or []) if v.get("available") is True and _num(v.get("price")) > 0]
                price_note = f" ({cur}{min(avail_prices):.2f})" if avail_prices else ""
                llms_lines.append(f"- [{clean_text(p.get('title') or p.get('handle'), 70)}]({origin}/products/{p['handle']}){price_note}")
        artifacts["llms_txt_draft"] = "\n".join(llms_lines)

    if not ai_audit.get("has_valid_product_schema") or ai_audit.get("has_price_mismatch_schema") or ai_audit.get("has_invalid_json_ld"):
        artifacts["product_json_ld_snippet"] = (
            '<script type="application/ld+json">\n'
            '{\n'
            '  "@context": "https://schema.org/",\n'
            '  "@type": "Product",\n'
            '  "name": {{ product.title | json }},\n'
            '  "image": {{ product.featured_image | image_url: width: 1200 | prepend: "https:" | json }},\n'
            '  "description": {{ product.description | strip_html | truncate: 300 | json }},\n'
            '  "sku": {{ product.selected_or_first_available_variant.sku | json }},\n'
            '  "offers": {\n'
            '    "@type": "Offer",\n'
            '    "url": {{ shop.url | append: product.selected_or_first_available_variant.url | json }},\n'
            '    "priceCurrency": {{ cart.currency.iso_code | json }},\n'
            '    "price": {{ product.selected_or_first_available_variant.price | money_without_currency | json }},\n'
            '    "availability": "https://schema.org/{% if product.selected_or_first_available_variant.available %}InStock{% else %}OutOfStock{% endif %}"\n'
            '  }\n'
            '}\n'
            '</script>'
        )

    patch_notes: list[str] = []
    if dead_scripts:
        patch_notes.append("Remove dead third-party script snippets in layout/theme.liquid:")
        for d in dead_scripts[:6]:
            patch_notes.append(f"  - {d.get('vendor') or d.get('host')} ({d.get('sample_url') or d.get('host')}) -> HTTP {d.get('status')}")
    if head_media.get("head_blocking_scripts"):
        patch_notes.append("Add defer to synchronous <head> scripts where safe:")
        for hs in head_media["head_blocking_scripts"][:5]:
            patch_notes.append(f"  - <script src=\"{hs.get('src')}\" defer></script>")
    if head_media.get("hero_lazy_loaded") or head_media.get("hero_missing_fetchpriority"):
        patch_notes.append(
            "Above-the-fold hero <img> optimization: replace loading=\"lazy\" with loading=\"eager\" fetchpriority=\"high\"."
        )
    if head_media.get("images_missing_dimensions", 0) >= 4:
        patch_notes.append(
            f"Add explicit width and height attributes on {head_media['images_missing_dimensions']} homepage <img> tags to prevent layout shift (CLS)."
        )
    if head_media.get("missing_fonts_preconnect"):
        patch_notes.append(
            'Add preconnect before Google Fonts: <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>'
        )
    if async_urls and len(async_urls) >= 3:
        patch_notes.append(
            f"Audit {len(async_urls)} legacy window.asyncLoad ScriptTag URLs in Shopify Admin -> Apps & Settings (Theme App Embeds replacement)."
        )
    if patch_notes:
        artifacts["theme_cleanup_patch"] = "\n".join(patch_notes)

    summary = (
        f"{len(flagged)} actionable diagnostic item{'s' if len(flagged) != 1 else ''} prioritized; "
        f"{len(artifacts)} copy-ready Shopify fix artifact{'s' if len(artifacts) != 1 else ''} generated."
        if flagged else "No critical or warning technical issues detected on the public storefront."
    )
    return {"summary": summary, "items": items, "artifacts": artifacts}


def detect_announcement_stale_year(home_html: str, current_year: int | None = None) -> list[str]:
    year = current_year or _dt.datetime.now(tz=_dt.timezone.utc).year
    region = str(home_html or "")[:32000]
    pattern = re.compile(
        r"(?:black\s*friday|cyber\s*monday|holiday\s*sale|summer\s*sale|winter\s*sale|new\s*year\s*sale|"
        r"promo|discount|flash\s*sale)[^<\n]{0,45}\b(202[0-6])\b|"
        r"\b(202[0-6])\b[^<\n]{0,45}(?:black\s*friday|cyber\s*monday|holiday\s*sale|summer\s*sale|winter\s*sale|promo|discount|flash\s*sale)",
        re.I,
    )
    matches: list[str] = []
    for m in pattern.finditer(region):
        yr = int(m.group(1) or m.group(2))
        if yr < year:
            cleaned = re.sub(r"<[^>]+>", " ", m.group(0))
            matches.append(clean_text(cleaned, 80))
        if len(matches) >= 3:
            break
    return matches


def extract_custom_policy_links(home_html: str, base_origin: str) -> dict[str, str | None]:
    links: dict[str, str | None] = {"refund": None, "shipping": None, "privacy": None}
    for m in re.finditer(r"href\s*=\s*[\"']([^\"'#]+)[\"']", str(home_html or ""), re.I):
        raw = m.group(1).strip()
        if not raw or raw.startswith(("mailto:", "tel:", "javascript:")):
            continue
        resolved = urljoin(base_origin + "/", raw)
        parts = urlsplit(resolved)
        if f"{parts.scheme}://{parts.netloc}".lower() != base_origin.lower():
            continue
        path = (parts.path or "").lower()
        if not links["refund"] and re.search(r"refund|return|returns-policy|return-policy|exchange", path):
            links["refund"] = f"{base_origin}{parts.path}"
        if not links["shipping"] and re.search(r"shipping|delivery|dispatch", path):
            links["shipping"] = f"{base_origin}{parts.path}"
        if not links["privacy"] and re.search(r"privacy|privacy-policy", path):
            links["privacy"] = f"{base_origin}{parts.path}"
    return links


def compute_pillar_scores(checks: list[dict[str, Any]]) -> tuple[int, dict[str, int]]:
    pillars: dict[str, int] = {}
    for key in PILLAR_WEIGHTS:
        score = 100
        for chk in checks:
            if chk.get("pillar") != key:
                continue
            if chk.get("status") == "critical":
                score -= 34
            elif chk.get("status") == "warning":
                score -= 14
        pillars[key] = max(0, min(100, int(round(max(12, score)))))
    weighted = sum(pillars[k] * PILLAR_WEIGHTS[k] for k in PILLAR_WEIGHTS)
    critical_count = sum(1 for c in checks if c.get("status") == "critical")
    cap = 78 if critical_count >= 2 else 100
    overall = max(0, min(100, int(round(max(15, min(cap, weighted))))))
    return overall, pillars


def _safe_fetch(fn: Callable[..., FetchResult], *args: Any, **kwargs: Any) -> FetchResult | None:
    try:
        return fn(*args, **kwargs)
    except (FetchBlocked, FetchFailed):
        return None
    except Exception:
        return None


def run_storefront_diagnostics(
    snapshot: StorefrontSnapshot,
    *,
    get: Callable[..., FetchResult] = public_get,
    request: Callable[..., FetchResult] | None = None,
    deadline_seconds: float = 18.0,
) -> dict[str, Any] | None:
    """Run v2 technical diagnostics against a populated StorefrontSnapshot."""
    if not snapshot.origin or snapshot.status not in {"available", "partial"} or snapshot.homepage is None:
        return None

    started = time.monotonic()
    origin = snapshot.origin.rstrip("/")
    own_host = (urlsplit(origin).hostname or "").lower()
    home_html = snapshot.homepage.raw_html or ""
    req_fn = request if request is not None else (public_request if get is public_get else None)

    def remaining(cap: float) -> float:
        return max(1.0, min(cap, deadline_seconds - (time.monotonic() - started)))

    def head_or_get(url: str) -> FetchResult | None:
        if req_fn is not None:
            res = _safe_fetch(req_fn, "HEAD", url, allow_redirects=True, timeout=remaining(3.5), max_bytes=4096)
            if res is None or res.status in (405, 501):
                return _safe_fetch(get, url, timeout=remaining(3.5), max_bytes=16384)
            return res
        return _safe_fetch(get, url, timeout=remaining(3.5), max_bytes=16384)

    custom_policies = extract_custom_policy_links(home_html, origin)
    script_info = extract_script_records(home_html, own_host)
    async_urls = script_info["async_load_urls"]
    classified_scripts = script_info["scripts"]
    duplicate_pixels = detect_duplicate_ad_pixels(home_html)
    head_media = analyze_head_and_media(home_html, own_host, ttfb_ms=snapshot.homepage.ttfb_ms)

    # Probe delta routes: /llms.txt, /robots.txt, /sitemap.xml, privacy policy, plus secondary PDP if available
    products = snapshot.products or []
    candidate_pdps: list[tuple[str, dict[str, Any] | None]] = []
    if snapshot.product_page is not None:
        handle = urlsplit(snapshot.product_page.url).path.rsplit("/", 1)[-1]
        matched_prod = next((p for p in products if p.get("handle") == handle), None)
        candidate_pdps.append((snapshot.product_page.url, matched_prod))
    for prod in products:
        h = prod.get("handle")
        if h and not any(u.endswith("/products/" + h) for u, _ in candidate_pdps):
            candidate_pdps.append((f"{origin}/products/{h}", prod))
            if len(candidate_pdps) >= 2:
                break

    home_links = extract_internal_links(home_html, origin, max_links=16)

    with ThreadPoolExecutor(max_workers=6) as pool:
        llms_fut = pool.submit(_safe_fetch, get, f"{origin}/llms.txt", timeout=remaining(3.0), max_bytes=80_000)
        robots_fut = pool.submit(_safe_fetch, get, f"{origin}/robots.txt", timeout=remaining(3.0), max_bytes=60_000)
        sitemap_fut = pool.submit(_safe_fetch, get, f"{origin}/sitemap.xml", timeout=remaining(3.5), max_bytes=250_000)
        privacy_fut = pool.submit(_safe_fetch, get, f"{origin}/policies/privacy-policy", timeout=remaining(3.5), max_bytes=120_000)

        extra_pdp_fut = (
            pool.submit(_safe_fetch, get, candidate_pdps[1][0], timeout=remaining(4.0), max_bytes=600_000)
            if len(candidate_pdps) > 1 and (snapshot.product_page is None or candidate_pdps[1][0] != snapshot.product_page.url)
            else None
        )

        # Resolve candidate targets once sitemap finishes
        sitemap_res = sitemap_fut.result()
        sitemap_urls: list[str] = []
        if sitemap_res is not None and 200 <= sitemap_res.status < 300:
            first_locs = extract_xml_locs(sitemap_res.text(), 12)
            prod_child = next((u for u in first_locs if "sitemap_products" in u.lower()), None)
            if prod_child:
                child_res = _safe_fetch(get, prod_child, timeout=remaining(3.5), max_bytes=200_000)
                if child_res is not None and 200 <= child_res.status < 300:
                    sitemap_urls = extract_xml_locs(child_res.text(), 8)
            else:
                sitemap_urls = first_locs[:8]

        crawl_targets: list[str] = []
        for u in [*home_links, *sitemap_urls]:
            try:
                p = urlsplit(u)
                if f"{p.scheme}://{p.netloc}".lower() == origin.lower() and u not in crawl_targets:
                    crawl_targets.append(u)
            except ValueError:
                continue
            if len(crawl_targets) >= 20:
                break

        non_pixel_scripts = [s for s in classified_scripts if not s["is_ad_pixel"] and s.get("sample_url")][:6]
        link_futures = [(u, pool.submit(head_or_get, u)) for u in crawl_targets]
        script_futures = [(s, pool.submit(head_or_get, s["sample_url"])) for s in non_pixel_scripts]

        probe_candidate = pick_cart_probe_candidate(products)
        cart_fut = pool.submit(run_safe_cart_probe, origin, probe_candidate, request_fn=req_fn)

        llms_res = llms_fut.result()
        robots_res = robots_fut.result()
        privacy_res = privacy_fut.result()
        cart_probe = cart_fut.result()

        dead_scripts = []
        for s_info, fut in script_futures:
            res = fut.result()
            if res is not None and (res.status in (404, 410) or res.status >= 500):
                dead_scripts.append({**s_info, "status": res.status})

        broken_links = []
        for url, fut in link_futures:
            res = fut.result()
            if res is not None and (res.status == 404 or res.status >= 500):
                broken_links.append({"path": urlsplit(url).path or "/", "status": res.status})

    pdp_audits: list[dict[str, Any]] = []
    if snapshot.product_page is not None and snapshot.product_page.raw_html:
        pdp_audits.append(analyze_pdp_html(snapshot.product_page.raw_html, snapshot.product_page.url, candidate_pdps[0][1] if candidate_pdps else None))
    if extra_pdp_fut is not None:
        extra_res = extra_pdp_fut.result()
        if extra_res is not None and 200 <= extra_res.status < 300:
            pdp_audits.append(analyze_pdp_html(extra_res.text(), candidate_pdps[1][0], candidate_pdps[1][1]))

    # Policy fallback resolution using snapshot.pages + privacy + custom links
    def _policy_ok(page_key: str, custom_href: str | None) -> tuple[bool, str | None]:
        pg = snapshot.pages.get(page_key)
        if pg is not None and len(pg.text) >= 120:
            return True, None
        if custom_href:
            fb = _safe_fetch(get, custom_href, timeout=3.0, max_bytes=120_000)
            if fb is not None and 200 <= fb.status < 300 and len(html_words(fb.text())) >= 20:
                return True, None
            return False, f"HTTP {fb.status}" if fb else "unreachable"
        return False, "404"

    refund_ok, refund_err = _policy_ok("refund_policy", custom_policies.get("refund"))
    shipping_ok, shipping_err = _policy_ok("shipping_policy", custom_policies.get("shipping"))
    privacy_ok = privacy_res is not None and 200 <= privacy_res.status < 300 and len(html_words(privacy_res.text())) >= 20
    if not privacy_ok and custom_policies.get("privacy"):
        fb_priv = _safe_fetch(get, custom_policies["privacy"], timeout=3.0, max_bytes=120_000)
        privacy_ok = fb_priv is not None and 200 <= fb_priv.status < 300 and len(html_words(fb_priv.text())) >= 20

    ai_audit = analyze_structured_and_ai(home_html=home_html, pdp_audits=pdp_audits, llms_res=llms_res, robots_res=robots_res)

    # Catalog & margin scan
    scanned_variants = 0
    zero_price: list[str] = []
    thin_desc: list[str] = []
    sold_out: list[str] = []
    missing_imgs: list[str] = []
    bad_compare: list[str] = []
    for prod in products:
        variants = prod.get("variants") or []
        scanned_variants += len(variants)
        zero_var = next((v for v in variants if _num(v.get("price")) == 0.0 and v.get("available") is not False), None)
        if zero_var:
            zero_price.append(f"{prod.get('title')} ({zero_var.get('title') or 'Default'})")
        bad_cmp = next((v for v in variants if _num(v.get("compare_at_price")) > 0 and _num(v.get("compare_at_price")) <= _num(v.get("price"))), None)
        if bad_cmp:
            bad_compare.append(str(prod.get("handle") or prod.get("title")))
        if len(" ".join(html_words(prod.get("body_html")))) < 80:
            thin_desc.append(str(prod.get("handle") or prod.get("title")))
        if variants and all(v.get("available") is False for v in variants):
            sold_out.append(str(prod.get("handle") or prod.get("title")))
        if not prod.get("images"):
            missing_imgs.append(str(prod.get("handle") or prod.get("title")))

    stale_promos = detect_announcement_stale_year(home_html)
    checks: list[dict[str, Any]] = []

    # ── Pillar 1: Checkout & Live Cart Flow ──────────────────────────────────
    if cart_probe["status"] in ("rejected_422", "stale_cart_state", "error"):
        checks.append({
            "id": "cart_ajax_probe",
            "pillar": "checkout_cart",
            "category": "Live Cart & Checkout Flow",
            "status": "critical",
            "title": (
                "Add-to-Cart API succeeded, but cart.js returned 0 items (cart state mismatch)"
                if cart_probe["status"] == "stale_cart_state"
                else "Live Add-to-Cart probe rejected active catalog SKU"
            ),
            "detail": cart_probe["reason"],
            "evidence_items": [x for x in [
                f"POST /cart/add.js -> {cart_probe.get('add_status') or 'network error'}",
                f"/products/{cart_probe['product_handle']}" if cart_probe.get("product_handle") else origin,
                f"variant_id: {cart_probe['tested_variant_id']}" if cart_probe.get("tested_variant_id") else None,
            ] if x],
            "proof_receipt": cart_probe,
            "fix_hint": "Inspect cart AJAX themes, inventory hooks, or selling-plan constraints on this variant.",
        })
    elif cart_probe["status"] in ("bot_challenge", "requires_selling_plan"):
        checks.append({
            "id": "cart_ajax_probe",
            "pillar": "checkout_cart",
            "category": "Live Cart & Checkout Flow",
            "status": "warning",
            "title": (
                "Strict bot challenge returned on /cart/add.js AJAX request"
                if cart_probe["status"] == "bot_challenge"
                else "Flagship variant requires a subscription selling plan on quick-add"
            ),
            "detail": cart_probe["reason"],
            "evidence_items": [x for x in [
                f"POST /cart/add.js -> {cart_probe.get('add_status')}",
                f"/products/{cart_probe['product_handle']}" if cart_probe.get("product_handle") else None,
            ] if x],
            "proof_receipt": cart_probe,
            "fix_hint": "Verify mobile shoppers and one-time buyers can add this item without friction.",
        })
    elif cart_probe["status"] == "verified":
        checks.append({
            "id": "cart_ajax_probe",
            "pillar": "checkout_cart",
            "category": "Live Cart & Checkout Flow",
            "status": "pass",
            "title": "Live Add-to-Cart, cart state, and checkout handoff verified",
            "detail": cart_probe["reason"],
            "evidence_items": [x for x in [
                "POST /cart/add.js -> 200",
                f"GET /cart.js -> item_count {cart_probe.get('cart_item_count')}",
                f"GET /checkout -> {cart_probe['checkout_handoff_status']}" if cart_probe.get("checkout_handoff_status") else None,
                "Cart cleared cleanly" if cart_probe.get("cleaned_up") else None,
            ] if x],
            "proof_receipt": cart_probe,
            "fix_hint": None,
        })

    if pdp_audits:
        primary_pdp = pdp_audits[0]
        pdp_path = urlsplit(primary_pdp["url"]).path or "/"
        issues_bb: list[str] = []
        if not primary_pdp["has_atc_form"]:
            issues_bb.append("No standard /cart/add form found in initial HTML")
        if primary_pdp["submit_disabled_initially"]:
            issues_bb.append("Primary submit button initially disabled")
        if not primary_pdp["has_express_wallet"]:
            issues_bb.append("No Shop Pay / Apple Pay / Google Pay wallet markup detected")
        if primary_pdp["dropdown_only_variants"]:
            issues_bb.append("Dropdown-only variant selector (higher mobile tap friction)")

        if not primary_pdp["has_atc_form"] or primary_pdp["submit_disabled_initially"]:
            checks.append({
                "id": "pdp_buy_box",
                "pillar": "checkout_cart",
                "category": "PDP Buy-Box Integrity",
                "status": "warning",
                "title": "Product page buy-box shows potential add-to-cart friction",
                "detail": f"Inspected {pdp_path}: {'; '.join(issues_bb)}.",
                "evidence_items": [pdp_path, *issues_bb[:3]],
                "proof_receipt": primary_pdp,
                "fix_hint": "Ensure the product form initializes enabled with clear variant selection.",
            })
        elif not primary_pdp["has_express_wallet"] or primary_pdp["dropdown_only_variants"] or not primary_pdp["has_shipping_reassurance"]:
            checks.append({
                "id": "pdp_conversion_ux",
                "pillar": "checkout_cart",
                "category": "PDP Conversion UX",
                "status": "warning",
                "title": (
                    "Express checkout wallets absent from sampled product page HTML"
                    if not primary_pdp["has_express_wallet"]
                    else "Product buy-box lacks delivery reassurance or visual variant swatches"
                ),
                "detail": "Mobile buyers frequently pause before checkout when accelerated wallets, delivery expectations, or visual swatches are absent from PDP markup.",
                "evidence_items": [x for x in [
                    pdp_path,
                    "No Shop Pay / Apple Pay markup" if not primary_pdp["has_express_wallet"] else None,
                    "Dropdown-only variant selector" if primary_pdp["dropdown_only_variants"] else None,
                    "No shipping/returns cue near buy box" if not primary_pdp["has_shipping_reassurance"] else None,
                ] if x],
                "proof_receipt": primary_pdp,
                "fix_hint": "Enable accelerated checkout wallets and concise shipping timing near Add to Cart.",
            })
        else:
            checks.append({
                "id": "pdp_buy_box",
                "pillar": "checkout_cart",
                "category": "PDP Buy-Box & Express Wallets",
                "status": "pass",
                "title": "Buy-box form, express wallet markup, and delivery clarity verified on PDP",
                "detail": f"Audited {pdp_path}: active cart form, express wallet cues, and delivery reassurance detected.",
                "evidence_items": [pdp_path, "Express wallets present"],
                "proof_receipt": primary_pdp,
                "fix_hint": None,
            })

    # ── Pillar 2: Speed & Script Hygiene ────────────────────────────────────
    non_pixel_apps = [s for s in classified_scripts if not s["is_ad_pixel"]]
    identified_vendors = [f"{s['vendor']}{' (asyncLoad)' if s['in_async_load'] else ''}" for s in non_pixel_apps if s.get("vendor")]

    if dead_scripts:
        checks.append({
            "id": "ghost_app_scripts",
            "pillar": "speed_scripts",
            "category": "Ghost Scripts & Bloat",
            "status": "critical",
            "title": f"{len(dead_scripts)} dead third-party app script endpoint{'s' if len(dead_scripts) != 1 else ''} detected in theme",
            "detail": "Residual script URLs from uninstalled or broken apps still issue network roundtrips on each visit, adding failed requests and mobile latency.",
            "evidence_items": [x for x in [
                *[f"{d.get('vendor') or d['host']} -> HTTP {d['status']}" for d in dead_scripts],
                f"{len(async_urls)} legacy asyncLoad ScriptTags" if async_urls else None,
            ] if x][:6],
            "proof_receipt": {
                "dead_script_endpoints": dead_scripts,
                "async_load_urls_count": len(async_urls),
                "identified_apps": identified_vendors,
            },
            "fix_hint": "Remove residual app snippets from theme.liquid and migrate legacy ScriptTags ahead of Shopify March 2027 deprecation.",
        })
    elif len(non_pixel_apps) >= 5 or len(async_urls) >= 4 or head_media["head_blocking_script_count"] >= 3:
        checks.append({
            "id": "third_party_script_load",
            "pillar": "speed_scripts",
            "category": "Ghost Scripts & Render Blocking",
            "status": "warning",
            "title": f"{len(non_pixel_apps)} third-party app host{'s' if len(non_pixel_apps) != 1 else ''} & {head_media['head_blocking_script_count']} blocking <head> script{'s' if head_media['head_blocking_script_count'] != 1 else ''}",
            "detail": "Multiple third-party app scripts and synchronous <head> scripts compete for main-thread time and may delay mobile rendering.",
            "evidence_items": [x for x in [
                *identified_vendors[:4],
                f"asyncLoad legacy scripts: {len(async_urls)}" if async_urls else None,
                f"Blocking <head> scripts: {head_media['head_blocking_script_count']}" if head_media["head_blocking_script_count"] else None,
            ] if x][:6],
            "proof_receipt": {
                "external_app_hosts": len(non_pixel_apps),
                "async_load_urls_count": len(async_urls),
                "head_blocking_scripts": head_media["head_blocking_scripts"],
                "identified_apps": identified_vendors,
            },
            "fix_hint": "Defer non-critical scripts and trim uninstalled app snippets in theme templates.",
        })
    else:
        checks.append({
            "id": "third_party_script_load",
            "pillar": "speed_scripts",
            "category": "Third-Party Script Hygiene",
            "status": "pass",
            "title": f"Lean third-party script footprint ({len(non_pixel_apps)} non-pixel app host{'s' if len(non_pixel_apps) != 1 else ''})",
            "detail": "Minimal synchronous head scripts and low third-party script fanout observed in homepage HTML.",
            "evidence_items": identified_vendors[:4],
            "proof_receipt": {
                "external_app_hosts": len(non_pixel_apps),
                "async_load_urls_count": len(async_urls),
                "head_blocking_script_count": head_media["head_blocking_script_count"],
            },
            "fix_hint": None,
        })

    if not head_media["has_viewport"]:
        checks.append({
            "id": "mobile_viewport",
            "pillar": "speed_scripts",
            "category": "Mobile Foundation",
            "status": "critical",
            "title": "Missing mobile viewport meta tag on homepage",
            "detail": "Mobile browsers fall back to desktop viewport layout when <meta name=\"viewport\"> is missing.",
            "evidence_items": ["<meta name=\"viewport\"> missing"],
            "proof_receipt": head_media,
            "fix_hint": "Add standard responsive <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">.",
        })
    elif head_media["hero_lazy_loaded"] or head_media["viewport_locks_zoom"]:
        checks.append({
            "id": "hero_lcp_lazy_load",
            "pillar": "speed_scripts",
            "category": "Mobile Speed & CWV",
            "status": "warning",
            "title": (
                "Above-the-fold hero image uses loading=\"lazy\""
                if head_media["hero_lazy_loaded"]
                else "Viewport tag restricts mobile pinch-to-zoom accessibility"
            ),
            "detail": (
                "Setting loading=\"lazy\" on the first prominent hero image may delay Largest Contentful Paint on mobile."
                if head_media["hero_lazy_loaded"]
                else "Disabling user zoom restricts mobile product inspection and accessibility."
            ),
            "evidence_items": [x for x in [
                "loading=\"lazy\" on hero image" if head_media["hero_lazy_loaded"] else None,
                "Missing fetchpriority=\"high\" on hero" if head_media["hero_missing_fetchpriority"] else None,
                "user-scalable=no / maximum-scale=1" if head_media["viewport_locks_zoom"] else None,
            ] if x],
            "proof_receipt": head_media,
            "fix_hint": "Use eager loading and fetchpriority=\"high\" on above-the-fold hero photography.",
        })

    ttfb_ms = head_media["ttfb_ms"]
    if (
        head_media["images_missing_dimensions"] >= 4
        or head_media["missing_fonts_preconnect"]
        or head_media["head_stylesheets"] >= 6
        or head_media["html_kb"] >= 350
    ):
        cls_evidence = [
            f"{head_media['images_missing_dimensions']} homepage <img> missing width/height"
            if head_media["images_missing_dimensions"] >= 4 else None,
            "fonts.googleapis.com without fonts.gstatic.com preconnect"
            if head_media["missing_fonts_preconnect"] else None,
            f"{head_media['head_stylesheets']} <head> stylesheets"
            if head_media["head_stylesheets"] >= 6 else None,
            f"HTML document size {head_media['html_kb']} KB"
            if head_media["html_kb"] >= 350 else None,
        ]
        checks.append({
            "id": "cls_render_hygiene",
            "pillar": "speed_scripts",
            "category": "Mobile Layout & Render Weight",
            "status": "warning",
            "title": "Mobile layout shift (CLS) or render-weight risks detected in homepage markup",
            "detail": "Images without explicit width/height attributes, excessive stylesheets, missing font preconnect hints, or heavy HTML markup can delay mobile paint and shift tap targets.",
            "evidence_items": [x for x in cls_evidence if x],
            "proof_receipt": {
                "images_missing_dimensions": head_media["images_missing_dimensions"],
                "missing_fonts_preconnect": head_media["missing_fonts_preconnect"],
                "head_stylesheets": head_media["head_stylesheets"],
                "html_kb": head_media["html_kb"],
            },
            "fix_hint": "Add explicit width/height attributes on hero/collection images and preconnect font origins.",
        })

    if ttfb_ms > 1200:
        checks.append({
            "id": "ttfb_speed",
            "pillar": "speed_scripts",
            "category": "Storefront Edge Response",
            "status": "warning",
            "title": f"Slow initial storefront HTML response ({ttfb_ms} ms)",
            "detail": "High initial document latency may delay first paint for mobile visitors arriving from ads.",
            "evidence_items": [f"Measured TTFB: {ttfb_ms} ms", f"HTML weight: {head_media['html_kb']} KB"],
            "proof_receipt": {"ttfb_ms": ttfb_ms, "html_kb": head_media["html_kb"]},
            "fix_hint": "Trim heavy Liquid render loops and defer third-party head assets.",
        })
    else:
        checks.append({
            "id": "ttfb_speed",
            "pillar": "speed_scripts",
            "category": "Storefront Edge Response",
            "status": "pass",
            "title": f"Initial HTML edge response measured at {ttfb_ms} ms" if ttfb_ms else "Initial HTML weight is compact",
            "detail": "Storefront document response stayed within healthy mobile bounds during this audit.",
            "evidence_items": [x for x in ([f"TTFB: {ttfb_ms} ms"] if ttfb_ms else []) + [f"HTML: {head_media['html_kb']} KB"]],
            "proof_receipt": {"ttfb_ms": ttfb_ms, "html_kb": head_media["html_kb"]},
            "fix_hint": None,
        })

    # ── Pillar 3: Ad-Click & Link Health ────────────────────────────────────
    if broken_links:
        checks.append({
            "id": "broken_internal_links",
            "pillar": "links_traffic",
            "category": "Ad-Click & Link Health",
            "status": "critical",
            "title": f"{len(broken_links)} storefront route{'s' if len(broken_links) != 1 else ''} returned HTTP {broken_links[0]['status']}",
            "detail": "Featured navigation, catalog, or sitemap links resolved to error responses, stopping shoppers before reaching a product or cart.",
            "evidence_items": [f"{b['path']} -> {b['status']}" for b in broken_links[:6]],
            "proof_receipt": {"urls_sampled": len(crawl_targets), "broken": broken_links},
            "fix_hint": "Create active Shopify URL redirects from broken paths to live products or collections.",
        })
    elif crawl_targets:
        checks.append({
            "id": "broken_internal_links",
            "pillar": "links_traffic",
            "category": "Ad-Click & Link Health",
            "status": "pass",
            "title": f"All {len(crawl_targets)} sampled storefront routes resolve cleanly",
            "detail": "Navigation, featured product/collection URLs, and sitemap samples returned live HTTP responses.",
            "evidence_items": [f"{len(crawl_targets)} routes verified (0 broken)"],
            "proof_receipt": {"urls_sampled": len(crawl_targets), "broken": []},
            "fix_hint": None,
        })

    if duplicate_pixels:
        checks.append({
            "id": "duplicate_ad_pixels",
            "pillar": "links_traffic",
            "category": "Attribution & Pixel Hygiene",
            "status": "warning",
            "title": f"Multiple ad pixel IDs detected on homepage ({', '.join(p['vendor'] for p in duplicate_pixels)})",
            "detail": "Multiple client-side pixel initializations on the same vendor can double-fire events or skew campaign reporting.",
            "evidence_items": [f"{p['vendor']}: {', '.join(p['ids'])}" for p in duplicate_pixels[:4]],
            "proof_receipt": {"duplicate_pixels": duplicate_pixels},
            "fix_hint": "Consolidate tracking into Shopify Customer Events (Web Pixels) and remove redundant theme.liquid pixel snippets.",
        })

    # ── Pillar 4: Catalog, Pricing & Hygiene ────────────────────────────────
    if zero_price:
        checks.append({
            "id": "zero_price_variants",
            "pillar": "catalog_margin",
            "category": "Pricing Integrity",
            "status": "critical",
            "title": f"{len(zero_price)} active catalog variant{'s' if len(zero_price) != 1 else ''} priced at zero",
            "detail": "Purchasable zero-price catalog variants expose checkout to unintended $0 orders.",
            "evidence_items": zero_price[:5],
            "proof_receipt": {"zero_price_count": len(zero_price), "samples": zero_price[:5]},
            "fix_hint": "Set intended retail prices or mark sample placeholders unavailable.",
        })
    elif products:
        checks.append({
            "id": "zero_price_variants",
            "pillar": "catalog_margin",
            "category": "Pricing Integrity",
            "status": "pass",
            "title": "Zero purchasable zero-price variants found",
            "detail": f"Checked {scanned_variants} variants across {len(products)} published products.",
            "evidence_items": [f"{scanned_variants} variants checked"],
            "proof_receipt": {"zero_price_count": 0, "scanned_variants": scanned_variants},
            "fix_hint": None,
        })

    if products and thin_desc:
        checks.append({
            "id": "thin_descriptions",
            "pillar": "catalog_margin",
            "category": "Conversion Copy",
            "status": "critical" if len(thin_desc) >= 5 else "warning",
            "title": f"{len(thin_desc)} of {len(products)} scanned products have minimal copy (<80 chars)",
            "detail": "Sparse product descriptions withhold fit, materials, and delivery clarity shoppers check prior to checkout.",
            "evidence_items": thin_desc[:5],
            "proof_receipt": {"thin_count": len(thin_desc), "total_products": len(products)},
            "fix_hint": "Expand flagship product copy with clear materials, sizing, and delivery bullets.",
        })
    elif products:
        checks.append({
            "id": "thin_descriptions",
            "pillar": "catalog_margin",
            "category": "Conversion Copy",
            "status": "pass",
            "title": "Product catalog copy depth looks healthy",
            "detail": f"All {len(products)} scanned products include 80+ characters of catalog copy.",
            "evidence_items": [],
            "proof_receipt": {"thin_count": 0, "total_products": len(products)},
            "fix_hint": None,
        })

    if products and sold_out:
        checks.append({
            "id": "sold_out_catalog",
            "pillar": "catalog_margin",
            "category": "Inventory Availability",
            "status": "warning",
            "title": f"{len(sold_out)} active catalog product{'s are' if len(sold_out) != 1 else ' is'} completely sold out",
            "detail": "Out-of-stock SKUs featured on the storefront may drop shoppers reaching the buy box unless restocked or redirected.",
            "evidence_items": sold_out[:5],
            "proof_receipt": {"sold_out_count": len(sold_out)},
            "fix_hint": "Reorder out-of-stock hero SKUs or move restock-date / notify-me cues above the fold.",
        })

    if bad_compare:
        checks.append({
            "id": "broken_compare_at_price",
            "pillar": "catalog_margin",
            "category": "Pricing Display",
            "status": "warning",
            "title": f"{len(bad_compare)} product{'s have' if len(bad_compare) != 1 else ' has'} compare-at price below or equal to retail",
            "detail": "Invalid compare-at prices can render confusing or missing discount badges.",
            "evidence_items": bad_compare[:5],
            "proof_receipt": {"count": len(bad_compare)},
            "fix_hint": "Clear or correct outdated compare-at price fields on affected variants.",
        })

    if missing_imgs:
        checks.append({
            "id": "missing_images",
            "pillar": "catalog_margin",
            "category": "Catalog Presentation",
            "status": "warning",
            "title": f"{len(missing_imgs)} published product{'s have' if len(missing_imgs) != 1 else ' has'} no product photos",
            "detail": "Listings missing product imagery leave shoppers unable to inspect scale or detail.",
            "evidence_items": missing_imgs[:5],
            "proof_receipt": {"missing_images_count": len(missing_imgs)},
            "fix_hint": "Add high-resolution primary photos across all published items.",
        })

    if stale_promos:
        checks.append({
            "id": "stale_promo_banner",
            "pillar": "catalog_margin",
            "category": "Storefront Hygiene",
            "status": "warning",
            "title": "Possible past-year seasonal promo date found in header copy",
            "detail": "Dated promo banners can signal neglected storefront updates to arriving visitors.",
            "evidence_items": stale_promos,
            "proof_receipt": {"matches": stale_promos},
            "fix_hint": "Refresh announcement bar banners for current promotions.",
        })

    # ── Pillar 5: Checkout Trust & AI Discovery ─────────────────────────────
    missing_pol: list[str] = []
    if not refund_ok:
        missing_pol.append(f"/policies/refund-policy ({refund_err or '404'})")
    if not shipping_ok:
        missing_pol.append(f"/policies/shipping-policy ({shipping_err or '404'})")
    if not privacy_ok:
        missing_pol.append("/policies/privacy-policy (missing)")

    if missing_pol:
        checks.append({
            "id": "missing_policies",
            "pillar": "trust_ai",
            "category": "Checkout Trust",
            "status": "warning",
            "title": f"{len(missing_pol)} core buyer trust polic{'y route looks' if len(missing_pol) == 1 else 'ies look'} missing or thin",
            "detail": "Missing shipping, return, or privacy information leaves buyer expectations unclear near checkout.",
            "evidence_items": missing_pol,
            "proof_receipt": {"missing_policies": missing_pol},
            "fix_hint": "Publish clear refund, shipping, and privacy pages in Shopify Settings -> Policies.",
        })
    else:
        checks.append({
            "id": "missing_policies",
            "pillar": "trust_ai",
            "category": "Checkout Trust",
            "status": "pass",
            "title": "Refund, shipping, and privacy policies are live",
            "detail": "Core buyer reassurance policy routes resolved with readable content.",
            "evidence_items": ["Refund, Shipping & Privacy policies live"],
            "proof_receipt": {"missing_policies": []},
            "fix_hint": None,
        })

    if ai_audit["robots_blocks_storefront"]:
        checks.append({
            "id": "ai_readability",
            "pillar": "trust_ai",
            "category": "AI Discovery & Indexing",
            "status": "critical",
            "title": "/robots.txt contains blanket Disallow: / blocking search & AI crawlers",
            "detail": "Global Disallow: / blocks search engines and AI shopping agents from indexing the storefront.",
            "evidence_items": ["/robots.txt -> Disallow: /"],
            "proof_receipt": ai_audit,
            "fix_hint": "Remove blanket Disallow: / rules in theme robots.txt.liquid.",
        })
    elif not ai_audit["has_valid_product_schema"] or not ai_audit["llms_txt_customized"] or ai_audit["has_price_mismatch_schema"] or ai_audit["blocked_ai_bots"]:
        gaps: list[str] = []
        if ai_audit["blocked_ai_bots"]:
            gaps.append(f"Blocked AI bots in /robots.txt: {', '.join(ai_audit['blocked_ai_bots'])}")
        if ai_audit["has_price_mismatch_schema"]:
            gaps.append("JSON-LD Offer price differs from /products.json retail price")
        if not ai_audit["has_product_schema"]:
            gaps.append("Product JSON-LD missing on sampled PDP")
        elif not ai_audit["has_valid_product_schema"]:
            gaps.append("Product JSON-LD Offer missing priceCurrency or availability")
        if not ai_audit["llms_txt_present"]:
            gaps.append("/llms.txt missing (404)")
        elif not ai_audit["llms_txt_customized"]:
            gaps.append("/llms.txt uses generic boilerplate without /products or /collections links")
        if not ai_audit["has_organization_schema"]:
            gaps.append("Organization JSON-LD missing on homepage")

        checks.append({
            "id": "ai_readability",
            "pillar": "trust_ai",
            "category": "AI Discovery & Schema",
            "status": "critical" if ai_audit["has_price_mismatch_schema"] else "warning",
            "title": (
                "JSON-LD structured Offer price differs from live variant pricing"
                if ai_audit["has_price_mismatch_schema"]
                else "Structured JSON-LD or customized /llms.txt gaps limit AI shopping visibility"
            ),
            "detail": "Complete Product Offer JSON-LD, accurate pricing markup, and a curated /llms.txt guide help AI shopping assistants cite products cleanly.",
            "evidence_items": gaps[:5],
            "proof_receipt": ai_audit,
            "fix_hint": "Include full Product Offer JSON-LD and customize /llms.txt with flagship collections.",
        })
    else:
        checks.append({
            "id": "ai_readability",
            "pillar": "trust_ai",
            "category": "AI Discovery & Schema",
            "status": "pass",
            "title": "Valid Product JSON-LD Offer schema and customized /llms.txt verified",
            "detail": "Storefront exposes structured product offers, canonical metadata, and customized AI catalog hints.",
            "evidence_items": ["Product JSON-LD Offer valid", "/llms.txt live & customized"],
            "proof_receipt": ai_audit,
            "fix_hint": None,
        })

    if ai_audit["has_invalid_json_ld"] or (
        head_media["html_kb"] >= 5 and (not ai_audit["has_canonical"] or not ai_audit["has_og_image"])
    ):
        meta_gaps = [
            "Malformed JSON-LD script syntax" if ai_audit["has_invalid_json_ld"] else None,
            "Missing <link rel=\"canonical\">" if not ai_audit["has_canonical"] else None,
            "Missing OpenGraph og:image preview" if not ai_audit["has_og_image"] else None,
        ]
        checks.append({
            "id": "structured_social_metadata",
            "pillar": "trust_ai",
            "category": "Schema & Social Share Metadata",
            "status": "warning",
            "title": (
                "Malformed JSON-LD structured data detected"
                if ai_audit["has_invalid_json_ld"]
                else "Missing canonical link or OpenGraph social preview image"
            ),
            "detail": "Invalid JSON-LD prevents crawlers from parsing rich attributes, while missing OpenGraph image tags leave blank cards when links are shared.",
            "evidence_items": [x for x in meta_gaps if x],
            "proof_receipt": {
                "has_invalid_json_ld": ai_audit["has_invalid_json_ld"],
                "has_canonical": ai_audit["has_canonical"],
                "has_og_title": ai_audit["has_og_title"],
                "has_og_image": ai_audit["has_og_image"],
            },
            "fix_hint": "Fix JSON-LD syntax errors and ensure snippets/meta-tags.liquid outputs canonical + og:image.",
        })

    rank = {"critical": 0, "warning": 1, "pass": 2}
    checks.sort(key=lambda c: rank.get(c["status"], 9))
    overall, pillars = compute_pillar_scores(checks)
    summary = {
        "critical": sum(1 for c in checks if c["status"] == "critical"),
        "warning": sum(1 for c in checks if c["status"] == "warning"),
        "pass": sum(1 for c in checks if c["status"] == "pass"),
    }
    scan_id = build_scan_id(own_host)
    remediation_plan = build_remediation_plan(
        origin=origin,
        title=snapshot.name or own_host,
        currency=_extract_currency_from_snapshot(snapshot),
        products=products,
        checks=checks,
        dead_scripts=dead_scripts,
        async_urls=async_urls,
        broken_links=broken_links,
        head_media=head_media,
        ai_audit=ai_audit,
        refund_ok=refund_ok,
        shipping_ok=shipping_ok,
        privacy_ok=privacy_ok,
    )

    return {
        "version": 2,
        "scan_id": scan_id,
        "share_url": f"{PUBLIC_SCAN_BASE_URL}/{scan_id}",
        "is_sample": False,
        "persisted": False,
        "scanned_at": _dt.datetime.now(tz=_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "duration_ms": int((time.monotonic() - started) * 1000),
        "store": {
            "domain": own_host,
            "title": snapshot.name or own_host,
            "is_shopify": snapshot.is_shopify,
            "ttfb_ms": ttfb_ms,
            "scanned_products": len(products),
            "scanned_variants": scanned_variants,
        },
        "score": overall,
        "score_band": "healthy" if overall >= 85 else "needs_attention" if overall >= 65 else "at_risk",
        "pillars": pillars,
        "summary": summary,
        "diagnostics": {
            "cart_probe": cart_probe,
            "ghost_scripts": {
                "external_hosts": len(non_pixel_apps),
                "async_load_count": len(async_urls),
                "async_load_urls": len(async_urls),
                "dead_hosts": len(dead_scripts),
                "dead_script_endpoints": len(dead_scripts),
                "vendors": list(dict.fromkeys(s["vendor"] for s in non_pixel_apps if s.get("vendor")))[:10],
                "ad_pixels": [s.get("vendor") or s["host"] for s in classified_scripts if s["is_ad_pixel"]][:8],
                "duplicate_pixels": duplicate_pixels,
            },
            "performance": {
                "ttfb_ms": ttfb_ms,
                "html_kb": head_media["html_kb"],
                "head_blocking_scripts": head_media["head_blocking_script_count"],
                "head_stylesheets": head_media["head_stylesheets"],
                "hero_lazy_loaded": head_media["hero_lazy_loaded"],
                "viewport_locks_zoom": head_media["viewport_locks_zoom"],
                "images_missing_dimensions": head_media["images_missing_dimensions"],
                "missing_fonts_preconnect": head_media["missing_fonts_preconnect"],
            },
            "crawler": {
                "checked_count": len(crawl_targets),
                "urls_sampled": len(crawl_targets),
                "broken_count": len(broken_links),
                "broken_urls": [b["path"] for b in broken_links[:12]],
            },
            "pdp_audit": pdp_audits[0] if pdp_audits else None,
            "ai_readability": ai_audit,
        },
        "checks": checks,
        "remediation_plan": remediation_plan,
        "limitations": [
            "Public diagnostic checks live HTML, catalog JSON, scripts, sitemap links, and an ephemeral anonymous cart probe. Revenue at risk and order conversion require connected Shopify store analytics.",
        ],
    }


def _num(val: Any) -> float:
    try:
        return float(val)
    except (TypeError, ValueError):
        return -1.0
