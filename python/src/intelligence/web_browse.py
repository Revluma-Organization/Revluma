"""Open one public web page for Rev, the way a shopper's browser would.

Rev's agent can call ``browse_page`` on any public website: the merchant's own
storefront (to see what shoppers actually see), competitor product pages,
marketplaces, app and platform documentation, news. The URL comes from the
model and therefore from untrusted input, so every request goes through
``storefront.public_fetch.public_get``:

* https only on the default port, public hostnames only, no credentials;
* DNS resolved once, every address must be public, the connection is pinned
  to that address and redirects are re-validated hop by hop (no SSRF, no DNS
  rebinding);
* GET only, no cookies, no authentication, no form submission: Rev reads the
  web, it never acts on it;
* bodies are size-capped and requests time-bounded.

On top of the transport rules, this module refuses sign-in and admin surfaces
(Shopify admin, account pages, checkouts) and enforces a privacy rule for
URLs Rev composes itself (see ``check_url_privacy``).

Everything returned is untrusted page content. Structured facts (product
names, prices, availability from JSON-LD, Open Graph product tags, or the
Shopify ``/products/<handle>.js|.json`` endpoints) are extracted
deterministically so the agent can quote a price with a citable fact id
instead of copying numbers out of free text.
"""
from __future__ import annotations

import json
import re
import threading
import time
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Callable, Iterable
from urllib.parse import urlsplit, urlunsplit

from .storefront.public_fetch import FetchBlocked, FetchFailed, FetchResult, public_get, validate_url
from .storefront.reader import clean_text, parse_page

BROWSE_TIMEOUT_SECONDS = 9.0
BROWSE_MAX_BYTES = 3 * 1024 * 1024
MAX_PAGE_TEXT = 5000
MAX_LINKS = 40
MAX_PRODUCTS = 12
CACHE_TTL_SECONDS = 300
CACHE_MAX = 128

_TEXT_TYPES = ("text/html", "application/xhtml+xml", "text/plain", "application/json", "application/ld+json",
               "text/xml", "application/xml", "application/rss+xml", "application/atom+xml", "text/csv",
               "application/javascript", "text/javascript")

# Sign-in, admin and transactional surfaces. Rev never authenticates, so these
# can only show login walls; refusing them also keeps the agent away from
# anything that looks like acting on a store.
_BLOCKED_HOSTS = ("admin.shopify.com", "accounts.shopify.com", "partners.shopify.com",
                  "login.microsoftonline.com", "accounts.google.com")
_BLOCKED_PATH = re.compile(r"^/(?:admin|account|accounts|checkouts?|wallets|password|login|signin|sign-in|"
                           r"oauth|auth|services/login_with_shop)(?:/|$)", re.I)

# Identifiers that must never be sent to a third-party site in a URL Rev
# composes itself: emails, order references, long numeric ids, phone numbers.
_PRIVATE_IN_URL = re.compile(r"@|%40|#\d{3,}|%23\d{3,}|\b\d{6,}\b|order[\s_-]*(?:no|number|id)|"
                             r"\+?\d[\d\s().-]{8,}\d", re.I)

_JSON_LD = re.compile(r"<script[^>]+type=[\"']application/ld\+json[\"'][^>]*>([\s\S]*?)</script>", re.I)
_SHOPIFY_PRODUCT_ENDPOINT = re.compile(r"^/(?:[a-z]{2}(?:-[a-z]{2})?/)?products/[^/]+\.(js|json)$", re.I)


class BrowseRefused(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def normalize_host(value: str | None) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().lower()
    if "://" in text:
        text = urlsplit(text).hostname or ""
    text = text.split("/")[0].split(":")[0].rstrip(".")
    return text or None


def host_matches(host: str, allowed: Iterable[str]) -> bool:
    host = (host or "").lower().rstrip(".")
    for entry in allowed:
        entry = (entry or "").lower().rstrip(".")
        if entry and (host == entry or host.endswith("." + entry)
                      or host.removeprefix("www.") == entry.removeprefix("www.")):
            return True
    return False


def normalize_url(raw: Any) -> str:
    """Accept what a model or merchant writes (bare host, http) and return an https URL."""
    if not isinstance(raw, str):
        raise BrowseRefused("invalid_url")
    text = raw.strip()
    if not text or len(text) > 2000 or any(ch in text for ch in "\r\n\t "):
        raise BrowseRefused("invalid_url")
    if text.lower().startswith("http://"):
        text = "https://" + text[7:]
    elif "://" not in text:
        text = "https://" + text.lstrip("/")
    try:
        normalized, _host = validate_url(text)
    except FetchBlocked as exc:
        raise BrowseRefused(exc.code) from exc
    parts = urlsplit(normalized)
    return urlunsplit((parts.scheme, parts.netloc, parts.path or "/", parts.query, ""))


def check_surface(url: str) -> None:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if host_matches(host, _BLOCKED_HOSTS):
        raise BrowseRefused("sign_in_or_admin_surface")
    if _BLOCKED_PATH.search(parts.path or "/"):
        raise BrowseRefused("sign_in_or_admin_surface")


def check_url_privacy(url: str, *, merchant_hosts: Iterable[str] = (), discovered_urls: Iterable[str] = (),
                      private_check: Callable[[str], str | None] | None = None) -> str | None:
    """Return a refusal reason when a URL could carry private merchant data off-platform.

    * The merchant's own storefront: always allowed (it is their own server).
    * A URL Rev discovered (a search result, a link on a page it opened, or a
      URL the merchant wrote): allowed, its identifiers came from the web.
    * Any other URL composed by the model: its path and query must not contain
      emails, order references, long numeric ids or phone-like numbers, and
      must pass the conversation's private-context guard.
    """
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if host_matches(host, merchant_hosts):
        return None
    canonical = _canonical(url)
    if canonical in {_canonical(item) for item in discovered_urls if isinstance(item, str)}:
        return None
    tail = (parts.path or "") + ("?" + parts.query if parts.query else "")
    if _PRIVATE_IN_URL.search(tail):
        return "private_identifier_in_url"
    if private_check is not None:
        readable = re.sub(r"[/_+\-=&?.%]+", " ", tail)
        reason = private_check(readable) if readable.strip() else None
        if reason and reason not in ("empty_query", "query_too_long"):
            return "private_context_in_url"
    return None


def _canonical(url: str) -> str:
    try:
        parts = urlsplit(url.strip())
    except ValueError:
        return url
    host = (parts.hostname or "").lower().removeprefix("www.")
    path = (parts.path or "/").rstrip("/") or "/"
    return f"{host}{path}?{parts.query}" if parts.query else f"{host}{path}"


# ---------------------------------------------------------------------------
# Structured product facts
# ---------------------------------------------------------------------------

def _money(value: Any, *, cents: bool = False) -> str | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        amount = Decimal(str(value).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        return None
    if amount < 0:
        return None
    if cents:
        amount = amount / 100
    return str(amount.quantize(Decimal("0.01")))


def _availability(value: Any) -> str | None:
    if isinstance(value, bool):
        return "in_stock" if value else "out_of_stock"
    text = str(value or "").lower()
    for marker, label in (("instock", "in_stock"), ("in_stock", "in_stock"), ("outofstock", "out_of_stock"),
                          ("out_of_stock", "out_of_stock"), ("soldout", "out_of_stock"), ("preorder", "preorder"),
                          ("backorder", "backorder"), ("discontinued", "discontinued"),
                          ("limitedavailability", "limited")):
        if marker in text.replace(" ", ""):
            return label
    return None


def _walk_json_ld(node: Any, out: list[dict], depth: int = 0) -> None:
    if depth > 6 or len(out) >= MAX_PRODUCTS * 4:
        return
    if isinstance(node, list):
        for entry in node[:50]:
            _walk_json_ld(entry, out, depth + 1)
        return
    if not isinstance(node, dict):
        return
    kind = node.get("@type")
    kinds = {str(k).lower() for k in (kind if isinstance(kind, list) else [kind]) if k}
    if kinds & {"product", "productgroup", "book", "individualproduct"}:
        name = clean_text(node.get("name"), 200)
        offers = node.get("offers")
        offer_list = offers if isinstance(offers, list) else [offers] if offers else []
        variants = node.get("hasVariant") if isinstance(node.get("hasVariant"), list) else []
        for variant in variants[:30]:
            _walk_json_ld(variant if isinstance(variant, dict) else {}, out, depth + 1)
        for offer in offer_list[:30]:
            if not isinstance(offer, dict):
                continue
            if str(offer.get("@type") or "").lower() == "aggregateoffer":
                for key, label in (("lowPrice", "low"), ("highPrice", "high")):
                    price = _money(offer.get(key))
                    if price is not None:
                        out.append({"name": name, "variant": label + " price", "price": price,
                                    "currency": clean_text(offer.get("priceCurrency"), 3) or None,
                                    "availability": _availability(offer.get("availability")),
                                    "sku": clean_text(node.get("sku"), 60) or None, "source": "json_ld"})
                continue
            spec = offer.get("priceSpecification") if isinstance(offer.get("priceSpecification"), dict) else {}
            price = _money(offer.get("price") if offer.get("price") is not None else spec.get("price"))
            if price is None:
                continue
            out.append({"name": name, "variant": clean_text(offer.get("name"), 120) or None, "price": price,
                        "currency": clean_text(offer.get("priceCurrency") or spec.get("priceCurrency"), 3) or None,
                        "availability": _availability(offer.get("availability")),
                        "sku": clean_text(offer.get("sku") or node.get("sku"), 60) or None, "source": "json_ld"})
    for key in ("@graph", "mainEntity", "itemListElement", "item"):
        if key in node:
            _walk_json_ld(node[key], out, depth + 1)


def extract_json_ld_products(raw_html: str) -> list[dict]:
    found: list[dict] = []
    for block in _JSON_LD.findall(raw_html or "")[:20]:
        try:
            data = json.loads(block.strip())
        except (ValueError, TypeError):
            continue
        _walk_json_ld(data, found)
    return _dedupe_products(found)


def extract_meta_products(meta: dict, title: str) -> list[dict]:
    price = _money(meta.get("product:price:amount") or meta.get("og:price:amount"))
    if price is None:
        return []
    return [{"name": clean_text(meta.get("og:title") or title, 200), "variant": None, "price": price,
             "currency": clean_text(meta.get("product:price:currency") or meta.get("og:price:currency"), 3) or None,
             "availability": _availability(meta.get("product:availability") or meta.get("og:availability")),
             "sku": None, "source": "meta_tags"}]


def extract_shopify_endpoint_products(path: str, body: str) -> list[dict]:
    """``/products/<handle>.js`` prices are integer cents; ``.json`` prices are decimal strings."""
    match = _SHOPIFY_PRODUCT_ENDPOINT.search(path or "")
    if not match:
        return []
    try:
        data = json.loads(body)
    except (ValueError, TypeError):
        return []
    cents = match.group(1).lower() == "js"
    product = data.get("product") if isinstance(data, dict) and isinstance(data.get("product"), dict) else data
    if not isinstance(product, dict):
        return []
    name = clean_text(product.get("title"), 200)
    found = []
    for variant in (product.get("variants") or [])[:50]:
        if not isinstance(variant, dict):
            continue
        price = _money(variant.get("price"), cents=cents)
        if price is None:
            continue
        available = variant.get("available")
        found.append({"name": name, "variant": clean_text(variant.get("title"), 120) or None, "price": price,
                      "currency": None,
                      "compare_at_price": _money(variant.get("compare_at_price"), cents=cents),
                      "availability": _availability(available) if isinstance(available, bool) else None,
                      "sku": clean_text(variant.get("sku"), 60) or None, "source": "shopify_product_endpoint"})
    return _dedupe_products(found)


def _dedupe_products(items: list[dict]) -> list[dict]:
    seen, unique = set(), []
    for item in items:
        key = (item.get("name"), item.get("variant"), item.get("price"), item.get("currency"))
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)
    return unique[:MAX_PRODUCTS]


# ---------------------------------------------------------------------------
# Fetch
# ---------------------------------------------------------------------------

_CACHE: dict[str, tuple[float, dict]] = {}
_CACHE_LOCK = threading.Lock()


def clear_cache() -> None:
    with _CACHE_LOCK:
        _CACHE.clear()


def _cache_get(url: str) -> dict | None:
    with _CACHE_LOCK:
        entry = _CACHE.get(url)
        if entry and time.monotonic() - entry[0] < CACHE_TTL_SECONDS:
            return entry[1]
        _CACHE.pop(url, None)
        return None


def _cache_put(url: str, value: dict) -> None:
    with _CACHE_LOCK:
        if len(_CACHE) >= CACHE_MAX:
            oldest = min(_CACHE, key=lambda key: _CACHE[key][0])
            _CACHE.pop(oldest, None)
        _CACHE[url] = (time.monotonic(), value)


@dataclass
class BrowseOptions:
    timeout: float = BROWSE_TIMEOUT_SECONDS
    max_bytes: int = BROWSE_MAX_BYTES
    text_limit: int = MAX_PAGE_TEXT


def browse(url: str, *, get: Callable[..., FetchResult] = public_get,
           options: BrowseOptions | None = None) -> dict:
    """Fetch and digest one page. Never raises; failures come back as a status."""
    options = options or BrowseOptions()
    started = time.monotonic()
    try:
        normalized = normalize_url(url)
        check_surface(normalized)
    except BrowseRefused as exc:
        return {"status": "blocked", "failure_category": exc.code, "url": str(url)[:500]}
    cached = _cache_get(normalized)
    if cached is not None:
        return {**cached, "cache_hit": True}
    try:
        result = get(normalized, timeout=options.timeout, max_bytes=options.max_bytes,
                     accept="text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5")
    except FetchBlocked as exc:
        return {"status": "blocked", "failure_category": exc.code, "url": normalized}
    except FetchFailed as exc:
        return {"status": "failed", "failure_category": exc.code, "url": normalized,
                "duration_ms": round((time.monotonic() - started) * 1000, 1)}
    except Exception:  # transport surprises degrade to a failed read
        return {"status": "failed", "failure_category": "network_error", "url": normalized,
                "duration_ms": round((time.monotonic() - started) * 1000, 1)}
    try:
        final = normalize_url(result.url)
        check_surface(final)
    except BrowseRefused as exc:
        return {"status": "blocked", "failure_category": exc.code, "url": str(result.url)[:500]}
    digest = digest_result(result, text_limit=options.text_limit)
    digest.update({"requested_url": normalized, "duration_ms": round((time.monotonic() - started) * 1000, 1),
                   "retrieved_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    if digest["status"] == "ok":
        _cache_put(normalized, digest)
    return digest


def digest_result(result: FetchResult, *, text_limit: int = MAX_PAGE_TEXT) -> dict:
    content_type = result.content_type
    base = {"url": result.url, "http_status": result.status, "content_type": content_type or None}
    if result.status >= 400:
        return {**base, "status": "http_error", "failure_category": f"http_{result.status}",
                "note": "The site answered with an error page; nothing on it is treated as evidence."}
    if content_type and not content_type.startswith(_TEXT_TYPES) and not content_type.endswith(("+json", "+xml")):
        return {**base, "status": "ok", "title": "", "text": "", "products": [], "links": [],
                "note": f"Non-text content ({content_type}); only metadata was read.",
                "size_bytes": len(result.body)}
    body = result.text()
    path = urlsplit(result.url).path or "/"
    if "html" in (content_type or "") or (not content_type and body.lstrip()[:1] == "<"):
        page = parse_page(result)
        products = extract_json_ld_products(body) or extract_meta_products(page.meta, page.title)
        links, seen = [], set()
        for href, label in page.links:
            if not isinstance(href, str) or not href.startswith("https://") or href in seen:
                continue
            seen.add(href)
            links.append({"url": href[:500], "text": clean_text(label, 100)})
            if len(links) >= MAX_LINKS:
                break
        return {**base, "status": "ok", "title": page.title, "description": page.description,
                "headings": [text for _tag, text in page.headings[:15]],
                "text": page.text[:text_limit], "text_truncated": len(page.text) > text_limit,
                "products": products, "links": links, "robots_meta": page.meta.get("robots") or None}
    products = extract_shopify_endpoint_products(path, body)
    text = body
    if "json" in (content_type or "") or body.lstrip()[:1] in "{[":
        try:
            text = json.dumps(json.loads(body), ensure_ascii=False, separators=(",", ":"))
        except (ValueError, TypeError):
            pass
    return {**base, "status": "ok", "title": "", "description": "", "headings": [],
            "text": clean_text(text, limit=text_limit), "text_truncated": len(text) > text_limit,
            "products": products, "links": []}
