"""Read a public storefront the way a careful shopper and an auditor would.

Collects only public data, in parallel and within a time budget:

* homepage HTML: copy, headings, navigation, images (with alt text), videos,
  audio, social links, email capture, review and chat widgets, trust copy;
* Shopify storefront JSON: ``/meta.json`` and the full ``/products.json``
  catalogue (variants, stock, prices, images, descriptions);
* per-product media (``/products/<handle>.js``) for videos and 3D models;
* one product page, the refund and shipping policies, and the about, FAQ and
  contact pages when the store links to them.

Everything read from a store is untrusted data. Nothing here follows
instructions found on a page; text is truncated and kept as evidence only.
"""
from __future__ import annotations

import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from html import unescape
from html.parser import HTMLParser
from typing import Any, Callable
from urllib.parse import urljoin, urlsplit

from .public_fetch import FetchBlocked, FetchFailed, FetchResult, public_get

PAGE_SIZE = 250
MAX_CATALOGUE_PAGES = 4
MAX_TEXT = 6000

SOCIAL_HOSTS = {
    "instagram": re.compile(r"instagram\.com/([A-Za-z0-9_.]{2,30})/?(?:[?#]|$)"),
    "tiktok": re.compile(r"tiktok\.com/@([A-Za-z0-9_.]{2,30})"),
    "facebook": re.compile(r"facebook\.com/([A-Za-z0-9.\-]{3,60})/?(?:[?#]|$)"),
    "x": re.compile(r"(?:^|//|\.)(?:twitter|x)\.com/([A-Za-z0-9_]{2,15})/?(?:[?#]|$)"),
    "youtube": re.compile(r"youtube\.com/(@[A-Za-z0-9_.\-]{2,40}|c/[A-Za-z0-9_.\-]{2,40}|channel/[A-Za-z0-9_\-]{10,40})"),
    "pinterest": re.compile(r"pinterest\.[a-z.]+/([A-Za-z0-9_]{3,30})/?(?:[?#]|$)"),
}
_SOCIAL_IGNORE = re.compile(r"^(?:p|reel|reels|explore|stories|accounts|share|sharer|sharer\.php|intent|"
                            r"home|search|hashtag|i|tr|plugins|dialog|watch|pin|groups|events)$", re.I)
APP_SIGNATURES = {
    "reviews": {"judge.me": "Judge.me", "judgeme": "Judge.me", "yotpo": "Yotpo", "loox": "Loox",
                "okendo": "Okendo", "stamped.io": "Stamped", "reviews.io": "REVIEWS.io",
                "trustpilot": "Trustpilot", "junip": "Junip", "air-reviews": "Air Reviews",
                "shopify-product-reviews": "Shopify Product Reviews"},
    "email_capture": {"klaviyo": "Klaviyo", "privy": "Privy", "omnisend": "Omnisend",
                      "mailchimp": "Mailchimp", "justuno": "Justuno", "shopify-forms": "Shopify Forms"},
    "chat": {"gorgias": "Gorgias", "tidio": "Tidio", "intercom": "Intercom", "zendesk": "Zendesk",
             "shopify-chat": "Shopify Inbox", "shopify_chat": "Shopify Inbox", "tawk.to": "tawk.to",
             "whatsapp": "WhatsApp"},
    "subscriptions": {"recharge": "Recharge", "skio": "Skio", "seal-subscriptions": "Seal",
                      "appstle": "Appstle"},
    "bnpl": {"afterpay": "Afterpay", "klarna": "Klarna", "sezzle": "Sezzle", "affirm": "Affirm",
             "shop-pay-installments": "Shop Pay Installments"},
}
PAGE_HINTS = {
    "about": re.compile(r"\b(?:about|our[\s-]story|who[\s-]we[\s-]are|founder)\b", re.I),
    "faq": re.compile(r"\b(?:faqs?|help|questions)\b", re.I),
    "contact": re.compile(r"\bcontact\b", re.I),
    "size_guide": re.compile(r"\bsize[\s-]?(?:guide|chart)\b", re.I),
}


class _PageParser(HTMLParser):
    """Lightweight, tolerant HTML extraction (no network, no scripts run)."""

    def __init__(self, base_url: str):
        super().__init__(convert_charrefs=True)
        self.base = base_url
        self.title = ""
        self.meta: dict[str, str] = {}
        self.headings: list[tuple[str, str]] = []
        self.links: list[tuple[str, str]] = []
        self.images: list[dict] = []
        self.videos: list[dict] = []
        self.audio: list[dict] = []
        self.forms_with_email = 0
        self.scripts: list[str] = []
        self.text_parts: list[str] = []
        self._stack: list[str] = []
        self._capture: str | None = None
        self._buffer: list[str] = []
        self._link_href: str | None = None
        self._link_text: list[str] = []
        self._skip = 0

    def _abs(self, value: str | None) -> str | None:
        if not value:
            return None
        value = value.strip()
        if value.startswith("//"):
            value = "https:" + value
        if value.startswith(("data:", "javascript:", "#")):
            return None
        return urljoin(self.base, value)

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag in ("script", "style", "noscript", "template"):
            self._skip += 1
            if tag == "script":
                src = a.get("src")
                if src:
                    self.scripts.append(src)
            return
        if tag == "meta":
            key = (a.get("property") or a.get("name") or "").lower()
            if key:
                self.meta[key] = a.get("content", "")[:500]
        elif tag == "title":
            # Only the document title: SVG icons carry their own <title> elements.
            if not self.title and "svg" not in self._stack:
                self._capture, self._buffer = "title", []
        elif tag in ("h1", "h2", "h3") and "svg" not in self._stack:
            self._capture, self._buffer = tag, []
        elif tag == "a":
            self._link_href = self._abs(a.get("href"))
            self._link_text = [a.get("aria-label", "")]
        elif tag == "img":
            src = a.get("src") or a.get("data-src") or (a.get("srcset") or "").split(" ")[0]
            url = self._abs(src)
            if url:
                self.images.append({"url": url, "alt": a.get("alt", "").strip(),
                                    "width": a.get("width", ""), "height": a.get("height", ""),
                                    "lazy": a.get("loading", "") == "lazy"})
        elif tag in ("video", "source") and (tag == "video" or (self._stack and self._stack[-1] in ("video", "audio"))):
            url = self._abs(a.get("src"))
            target = self.audio if self._stack and self._stack[-1] == "audio" else self.videos
            if url:
                target.append({"url": url, "type": a.get("type", ""), "kind": "file"})
            if tag == "video" and a.get("poster"):
                poster = self._abs(a.get("poster"))
                if poster:
                    self.images.append({"url": poster, "alt": "video poster", "width": "", "height": "", "lazy": False})
        elif tag == "audio":
            url = self._abs(a.get("src"))
            if url:
                self.audio.append({"url": url, "type": a.get("type", ""), "kind": "file"})
        elif tag == "iframe":
            url = self._abs(a.get("src") or a.get("data-src"))
            if url and re.search(r"youtube(?:-nocookie)?\.com/embed/|youtu\.be/|player\.vimeo\.com", url):
                self.videos.append({"url": url, "type": "embed", "kind": "embed"})
            if url and re.search(r"open\.spotify\.com/embed|soundcloud\.com", url):
                self.audio.append({"url": url, "type": "embed", "kind": "embed"})
        elif tag == "input" and a.get("type", "").lower() == "email":
            self.forms_with_email += 1
        if tag not in ("img", "meta", "input", "br", "hr", "source", "link"):
            self._stack.append(tag)

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript", "template"):
            self._skip = max(0, self._skip - 1)
            return
        if self._capture == tag:
            text = " ".join("".join(self._buffer).split())
            if tag == "title":
                self.title = text[:200]
            elif text:
                self.headings.append((tag, text[:200]))
            self._capture = None
        if tag == "a" and self._link_href:
            label = " ".join(" ".join(self._link_text).split())[:120]
            self.links.append((self._link_href, label))
            self._link_href = None
        if self._stack and self._stack[-1] == tag:
            self._stack.pop()
        elif tag in self._stack:
            while self._stack and self._stack.pop() != tag:
                pass

    def handle_data(self, data):
        if self._skip:
            return
        if self._capture:
            self._buffer.append(data)
        if self._link_href is not None:
            self._link_text.append(data)
        stripped = data.strip()
        if stripped:
            self.text_parts.append(stripped)


@dataclass
class PageSnapshot:
    url: str
    status: str = "unavailable"   # available | unavailable | blocked
    title: str = ""
    description: str = ""
    headings: list = field(default_factory=list)
    text: str = ""
    links: list = field(default_factory=list)
    images: list = field(default_factory=list)
    videos: list = field(default_factory=list)
    audio: list = field(default_factory=list)
    email_inputs: int = 0
    scripts: list = field(default_factory=list)
    meta: dict = field(default_factory=dict)
    raw_html_size: int = 0
    ttfb_ms: int = 0
    raw_html: str = field(default="", repr=False)
    error: str | None = None

    def to_dict(self) -> dict:
        return {key: getattr(self, key) for key in self.__dataclass_fields__ if key != "raw_html"}


@dataclass
class StorefrontSnapshot:
    requested: str
    origin: str
    status: str = "unavailable"     # available | partial | unavailable
    is_shopify: bool = False
    error: str | None = None
    meta: dict = field(default_factory=dict)
    products: list = field(default_factory=list)
    catalogue_truncated: bool = False
    homepage: PageSnapshot | None = None
    product_page: PageSnapshot | None = None
    pages: dict = field(default_factory=dict)          # about/faq/contact/refund_policy/shipping_policy
    product_media: dict = field(default_factory=dict)  # handle -> list of media entries
    raw_products_js: dict = field(default_factory=dict, repr=False)  # handle -> parsed /products/<handle>.js
    social: dict = field(default_factory=dict)
    apps: dict = field(default_factory=dict)
    read_at: str = ""
    duration_ms: int = 0
    requests: int = 0

    @property
    def name(self) -> str:
        site_name = self.homepage.meta.get("og:site_name") if self.homepage else None
        return (clean_text(self.meta.get("name"), 80) or clean_text(site_name, 80)
                or (urlsplit(self.origin).hostname or self.requested).removeprefix("www."))


def clean_text(value: Any, limit: int = 300) -> str:
    text = unescape(str(value or "")).replace("\u2014", "-").replace("\u2013", "-")
    return " ".join(text.split())[:limit]


def html_words(html: str | None) -> list[str]:
    text = re.sub(r"<(?:style|script)[\s\S]*?</(?:style|script)>", " ", str(html or ""), flags=re.I)
    return clean_text(re.sub(r"<[^>]+>", " ", text), limit=20000).split()


def parse_page(result: FetchResult) -> PageSnapshot:
    html = result.text()
    parser = _PageParser(result.url)
    try:
        parser.feed(html)
        parser.close()
    except Exception:  # malformed markup degrades to what was parsed
        pass
    text = clean_text(" ".join(parser.text_parts), limit=MAX_TEXT)
    return PageSnapshot(
        url=result.url, status="available", title=clean_text(parser.title, 200),
        description=clean_text(parser.meta.get("description") or parser.meta.get("og:description"), 400),
        headings=[(tag, clean_text(value, 200)) for tag, value in parser.headings[:40]],
        text=text, links=parser.links[:400], images=parser.images[:120], videos=parser.videos[:20],
        audio=parser.audio[:10], email_inputs=parser.forms_with_email, scripts=parser.scripts[:200],
        meta={key: value for key, value in parser.meta.items()
              if key in {"viewport", "og:image", "og:title", "og:description", "og:site_name",
                         "twitter:image", "description", "robots"}},
        raw_html_size=len(result.body),
        ttfb_ms=int(getattr(result, "elapsed_ms", 0) or 0),
        raw_html=html[:600_000])


def extract_social(links: list, raw_html: str = "") -> dict:
    found: dict[str, list[str]] = {}
    candidates = [href for href, _label in links] + re.findall(r"https?://[^\s\"'<>]+", raw_html or "")[:2000]
    for href in candidates:
        for network, pattern in SOCIAL_HOSTS.items():
            match = pattern.search(href)
            if not match:
                continue
            handle = match.group(1).rstrip(".")
            if _SOCIAL_IGNORE.match(handle.split("/")[-1]) or "shopify" in handle.lower():
                continue
            bucket = found.setdefault(network, [])
            if handle not in bucket and len(bucket) < 2:
                bucket.append(handle)
    emails = []
    for href in candidates:
        match = re.match(r"mailto:([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})", href or "")
        if match and match.group(1).lower() not in emails:
            emails.append(match.group(1).lower())
    if emails:
        found["email"] = emails[:3]
    return found


def detect_apps(scripts: list, raw_html: str) -> dict:
    haystack = (" ".join(scripts) + " " + (raw_html or "")[:400000]).lower()
    apps: dict[str, list[str]] = {}
    for category, signatures in APP_SIGNATURES.items():
        names = []
        for needle, label in signatures.items():
            if needle in haystack and label not in names:
                names.append(label)
        if names:
            apps[category] = names
    return apps


def normalize_target(value: str) -> str:
    raw = (value or "").strip()
    if not re.match(r"^[a-z][a-z0-9+.-]*://", raw, re.I):
        raw = "https://" + raw
    parts = urlsplit(raw)
    host = (parts.hostname or "").lower().rstrip(".")
    if not re.fullmatch(r"(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", host):
        raise FetchBlocked("not_a_store_domain")
    return f"https://{host}"


Getter = Callable[..., FetchResult]


def _safe(get: Getter, url: str, **kwargs) -> FetchResult | None:
    try:
        return get(url, **kwargs)
    except (FetchBlocked, FetchFailed):
        return None
    except Exception:
        return None


def _json(result: FetchResult | None) -> Any:
    if result is None or not (200 <= result.status < 300):
        return None
    try:
        return json.loads(result.body)
    except (ValueError, TypeError):
        return None


def _find_page(links: list, origin: str, kind: str) -> str | None:
    host = urlsplit(origin).hostname
    pattern = PAGE_HINTS[kind]
    for href, label in links:
        parts = urlsplit(href)
        if parts.hostname not in (host, None):
            continue
        if "/products/" in parts.path or "/collections/" in parts.path:
            continue
        if pattern.search(label or "") or pattern.search(parts.path.replace("-", " ")):
            return href.split("#")[0]
    return None


def read_storefront(target: str, *, get: Getter = public_get, deadline_seconds: float = 25.0,
                    product_media_limit: int = 4) -> StorefrontSnapshot:
    """Read one storefront. Never raises for site problems; reports them."""
    started = time.monotonic()
    requests = 0

    def remaining(cap: float) -> float:
        return max(1.0, min(cap, deadline_seconds - (time.monotonic() - started)))

    try:
        origin = normalize_target(target)
    except FetchBlocked as exc:
        return StorefrontSnapshot(requested=target, origin="", error=exc.code)
    snapshot = StorefrontSnapshot(requested=target, origin=origin,
                                  read_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))

    try:
        home = get(origin + "/", accept="text/html", timeout=remaining(10.0), max_bytes=4 * 1024 * 1024)
        requests += 1
    except FetchBlocked as exc:
        snapshot.error = "url_not_allowed" if exc.code != "private_address" else "private_address"
        return snapshot
    except FetchFailed as exc:
        snapshot.error = exc.code
        return snapshot
    origin = "https://" + (urlsplit(home.url).hostname or urlsplit(origin).hostname)
    snapshot.origin = origin
    raw_home = home.text()
    if "/password" in urlsplit(home.url).path:
        snapshot.error = "password_protected"
        return snapshot
    if 200 <= home.status < 300:
        snapshot.homepage = parse_page(home)
        snapshot.social = extract_social(snapshot.homepage.links, raw_home)
        snapshot.apps = detect_apps(snapshot.homepage.scripts, raw_home)
    hdrs = {str(k).lower(): str(v) for k, v in (home.headers or {}).items()}
    snapshot.is_shopify = bool(
        hdrs.get("x-shopid") or hdrs.get("x-shardid") or "shopify" in hdrs.get("powered-by", "").lower()
        or re.search(r"cdn\.shopify\.com|Shopify\.theme|shopify-section", raw_home)
    )

    with ThreadPoolExecutor(max_workers=6) as pool:
        meta_future = pool.submit(_safe, get, origin + "/meta.json", accept="application/json",
                                  timeout=remaining(8.0), max_bytes=512 * 1024)
        first_page = pool.submit(_safe, get, f"{origin}/products.json?limit={PAGE_SIZE}&page=1",
                                 accept="application/json", timeout=remaining(10.0))
        policy_futures = {
            "refund_policy": pool.submit(_safe, get, origin + "/policies/refund-policy", accept="text/html",
                                         timeout=remaining(8.0), max_bytes=2 * 1024 * 1024),
            "shipping_policy": pool.submit(_safe, get, origin + "/policies/shipping-policy", accept="text/html",
                                           timeout=remaining(8.0), max_bytes=2 * 1024 * 1024),
        }
        page_futures = {}
        if snapshot.homepage:
            for kind in ("about", "faq", "contact"):
                url = _find_page(snapshot.homepage.links, origin, kind)
                if url:
                    page_futures[kind] = pool.submit(_safe, get, url, accept="text/html",
                                                     timeout=remaining(8.0), max_bytes=2 * 1024 * 1024)
        meta = _json(meta_future.result())
        requests += 1
        if isinstance(meta, dict):
            snapshot.meta = meta
            snapshot.is_shopify = True
        catalogue = _json(first_page.result())
        requests += 1
        products: list = []
        if isinstance(catalogue, dict) and isinstance(catalogue.get("products"), list):
            snapshot.is_shopify = True
            products.extend(catalogue["products"])
            page = 2
            while len(catalogue.get("products") or []) >= PAGE_SIZE and page <= MAX_CATALOGUE_PAGES \
                    and deadline_seconds - (time.monotonic() - started) > 6:
                catalogue = _json(_safe(get, f"{origin}/products.json?limit={PAGE_SIZE}&page={page}",
                                        accept="application/json", timeout=remaining(10.0)))
                requests += 1
                if not isinstance(catalogue, dict) or not isinstance(catalogue.get("products"), list):
                    break
                products.extend(catalogue["products"])
                page += 1
            snapshot.catalogue_truncated = len(products) >= PAGE_SIZE * MAX_CATALOGUE_PAGES
        snapshot.products = products

        # Product media (videos, 3D) for the products a shopper meets first,
        # plus one full product page for on-page trust and information.
        live = [p for p in products if p.get("variants")]
        media_futures = {p.get("handle"): pool.submit(
            _safe, get, f"{origin}/products/{p.get('handle')}.js", accept="application/json",
            timeout=remaining(8.0), max_bytes=1024 * 1024) for p in live[:product_media_limit] if p.get("handle")}
        product_page_future = None
        if live:
            richest = max(live[:20], key=lambda p: len(p.get("images") or []))
            product_page_future = pool.submit(_safe, get, f"{origin}/products/{richest.get('handle')}",
                                              accept="text/html", timeout=remaining(8.0),
                                              max_bytes=3 * 1024 * 1024)
        for kind, future in policy_futures.items():
            result = future.result()
            requests += 1
            if result is not None and 200 <= result.status < 300 and "/policies/" in result.url:
                snapshot.pages[kind] = parse_page(result)
        for kind, future in page_futures.items():
            result = future.result()
            requests += 1
            if result is not None and 200 <= result.status < 300:
                snapshot.pages[kind] = parse_page(result)
        for handle, future in media_futures.items():
            data = _json(future.result())
            requests += 1
            if isinstance(data, dict):
                snapshot.raw_products_js[handle] = data
                if isinstance(data.get("media"), list):
                    snapshot.product_media[handle] = data["media"][:20]
        if product_page_future is not None:
            result = product_page_future.result()
            requests += 1
            if result is not None and 200 <= result.status < 300:
                snapshot.product_page = parse_page(result)
                raw = result.text()
                for category, names in detect_apps(snapshot.product_page.scripts, raw).items():
                    merged = snapshot.apps.setdefault(category, [])
                    merged.extend(name for name in names if name not in merged)

    if snapshot.homepage and (snapshot.products or snapshot.meta):
        snapshot.status = "available"
    elif snapshot.homepage:
        snapshot.status = "partial"
        snapshot.error = snapshot.error or ("catalogue_hidden" if snapshot.is_shopify else "not_shopify")
    else:
        snapshot.error = snapshot.error or "homepage_unavailable"
    snapshot.duration_ms = int((time.monotonic() - started) * 1000)
    snapshot.requests = requests
    return snapshot
