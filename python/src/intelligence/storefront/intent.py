"""Decide whether a message asks Rev to read a storefront, and which one.

Returns ``None`` for everything else so the existing router keeps ownership of
store-data questions ("check my store's revenue") and documentation questions
("what does help.shopify.com say about webhooks?").
"""
from __future__ import annotations

import re

from .reader import normalize_target
from .public_fetch import FetchBlocked

# Hosts that are platforms, documentation or Revluma itself, never "a store".
NON_STORE_HOSTS = (
    "shopify.com", "shopify.dev", "shopifycdn.com", "getrevluma.com", "revluma.com", "google.com",
    "youtube.com", "youtu.be", "instagram.com", "facebook.com", "tiktok.com", "x.com", "twitter.com",
    "linkedin.com", "pinterest.com", "reddit.com", "wikipedia.org", "github.com", "amazon.com",
    "apple.com", "vercel.app", "onrender.com", "localhost",
)
_URL = re.compile(r"https?://[^\s<>()\"']+", re.I)
_DOMAIN = re.compile(
    r"(?<![@\w.-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
    r"(?:com|co|shop|store|ng|uk|us|ca|au|nz|ie|de|fr|nl|es|it|in|za|ke|gh|io|net|org|co\.uk|com\.au|"
    r"com\.ng|myshopify\.com|boutique|clothing|fashion|beauty|style|online|site|biz|me|eu))\b(?:/[^\s]*)?",
    re.I)
_REVIEW_VERB = re.compile(
    r"\b(?:review|audit|critique|roast|assess|evaluate|analy[sz]e|look\s+(?:at|over|through)|go\s+(?:through|over)|"
    r"read|scan|check(?:\s+out)?|study|break\s+down|tear\s+down|feedback|thoughts?|opinion|"
    r"what\s+do\s+you\s+think|how\s+(?:does|do|can|could|would|should)\b.{0,30}\b(?:look|improve|better)|"
    r"improve|compare|vs\.?|versus|against|better\s+than|learn\s+from|spy|research)\b", re.I)
_OWN_SITE = re.compile(
    r"\b(?:my|our)\s+(?:own\s+)?(?:online\s+store|web\s*site|site|store\s*front|shop\s*front|homepage|home\s+page|"
    r"product\s+pages?|landing\s+page|store\s+design|shop\s+design|theme)\b", re.I)
_OWN_STORE = re.compile(r"\b(?:my|our)\s+(?:own\s+)?(?:store|shop)\b", re.I)
_JUDGEMENT = re.compile(r"\b(?:review|audit|critique|roast|assess|evaluate|tear\s+down|feedback\s+on|"
                        r"what\s+do\s+you\s+think\s+(?:of|about)|read|look\s+at|go\s+through)\b", re.I)
_COMPETITOR = re.compile(r"\b(?:competitors?|rivals?|competition|compar(?:e|ed|ing|ison)|vs\.?|versus|"
                         r"against|benchmark)\b", re.I)
# Store-data subjects stay with the evidence investigation.
_DATA_SUBJECT = re.compile(
    r"\b(?:revenue|sales|orders?|aov|average\s+order|conversion|checkouts?|abandon\w*|carts?|refunds?|"
    r"customers?|retention|traffic|sessions?|visitors?|sync\w*|webhooks?|inventory\s+levels?|profit|margin)\b",
    re.I)
# Explicit public storefront technical scan phrases override _DATA_SUBJECT when paired
# with a domain or own-storefront phrasing (e.g. "scan my storefront cart ajax").
_SCAN_SPECIFIC = re.compile(
    r"\b(?:ghost\s+scripts?|script\s*tags?|asyncload|llms\.txt|robots\.txt|"
    r"cart\s*(?:ajax|probe)|express\s*(?:wallet|checkout)s?|json[-\s]?ld|"
    r"broken\s+links?|dead\s+links?|404\s*(?:links?|pages?|routes?)|"
    r"storefront\s*(?:scan|audit|leak|health|review)|store\s+(?:leak\s+)?scan|"
    r"lazy\s*(?:hero|load)|zoom\s*lock|render[-\s]?blocking|ai\s+readability)\b",
    re.I)


def _is_store_host(host: str) -> bool:
    host = host.lower().removeprefix("www.")
    return not any(host == blocked or host.endswith("." + blocked) for blocked in NON_STORE_HOSTS) \
        or host.endswith(".myshopify.com")


def extract_store_urls(message: str) -> list[str]:
    """Distinct candidate store origins mentioned in the message, in order."""
    found: list[str] = []
    candidates = [m.group(0) for m in _URL.finditer(message or "")]
    stripped = _URL.sub(" ", message or "")
    candidates += [m.group(0) for m in _DOMAIN.finditer(stripped)]
    for candidate in candidates:
        try:
            origin = normalize_target(candidate.rstrip(".,;:!?)"))
        except FetchBlocked:
            continue
        host = origin.removeprefix("https://")
        if _is_store_host(host) and origin not in found:
            found.append(origin)
    return found[:2]


def detect_storefront_request(message: str) -> dict | None:
    """``{"kind": own|competitor|link, "urls": [...], "compare_with_own": bool, "needs_link": bool}``."""
    text = (message or "").strip()
    if not text:
        return None
    urls = extract_store_urls(text)
    competitor = bool(_COMPETITOR.search(text))
    own_site = bool(_OWN_SITE.search(text))
    own_store = bool(_OWN_STORE.search(text))
    data_text = re.sub(r"\bcart\s*(?:ajax|probe)s?\b", " ", text, flags=re.I)
    data_subject = bool(_DATA_SUBJECT.search(data_text))
    scan_specific = bool(_SCAN_SPECIFIC.search(text))
    words = len(text.split())
    if urls:
        url_only = words <= 3
        if not (url_only or _REVIEW_VERB.search(text) or competitor or scan_specific or "?" in text):
            return None
        if data_subject and not (competitor or _JUDGEMENT.search(text) or scan_specific):
            # "why did my sales drop after I changed brand.com's theme?" stays with the data path.
            return None
        kind = "competitor" if competitor else "link"
        compare = competitor and (own_store or own_site or bool(re.search(r"\b(?:me|us|mine|ours)\b", text, re.I)))
        return {"kind": kind, "urls": urls, "compare_with_own": compare and len(urls) == 1,
                "needs_link": False}
    if competitor and re.search(r"\b(?:competitors?|rivals?)\b(?:['’]s)?\s*(?:store|site|website|shop)?", text, re.I) \
            and _REVIEW_VERB.search(text) and not data_subject:
        return {"kind": "competitor", "urls": [], "compare_with_own": False, "needs_link": True}
    # Hybrid own-store question combining store metrics ("conversion drop", "revenue",
    # "checkout abandonment") AND storefront diagnostics stays on the full
    # evidence + agent investigation path, which can combine both toolsets.
    if data_subject:
        return None
    if scan_specific and (own_site or own_store or re.search(r"\bstorefront\b", text, re.I)):
        return {"kind": "own", "urls": [], "compare_with_own": False, "needs_link": False}
    if own_site and _REVIEW_VERB.search(text):
        return {"kind": "own", "urls": [], "compare_with_own": False, "needs_link": False}
    if own_store and _JUDGEMENT.search(text) and words <= 25:
        return {"kind": "own", "urls": [], "compare_with_own": False, "needs_link": False}
    return None
