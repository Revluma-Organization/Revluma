"""Ecommerce principles Rev applies to a storefront snapshot.

Each check is deterministic, names the exact product, page or number it rests
on, and returns either an ``issue`` or a ``strength`` (a good review says what
already works). Wording is advisory and avoids outcome or causal claims: the
public storefront shows what a shopper sees, not what they did.

Areas: catalogue, product_pages, homepage, trust, payments, discovery.
"""
from __future__ import annotations

import re
import statistics
from datetime import datetime, timezone
from typing import Any

from ..currency_format import CURRENCY_SYMBOLS, normalize_currency
from .reader import StorefrontSnapshot, clean_text, html_words

SEVERITY_RANK = {"high": 3, "medium": 2, "low": 1}
_NETWORK_NAMES = {"instagram": "Instagram", "tiktok": "TikTok", "facebook": "Facebook", "x": "X",
                  "youtube": "YouTube", "pinterest": "Pinterest"}
INSTALLMENT_COUNTRIES = {"US", "CA"}
_APPAREL = re.compile(r"\b(?:size|sizes|xs|s|m|l|xl|xxl|uk\s?\d|us\s?\d|eu\s?\d)\b", re.I)
_FREE_SHIPPING = re.compile(
    r"free (?:standard |express |uk |us |worldwide |domestic )?(?:shipping|delivery)"
    r"(?:[^.!?\n]{0,40}?(?:over|above|on orders (?:over|of|above)|orders over|when you spend)\s*"
    r"([£$€₦]|[A-Z]{3}\s?)?\s?(\d[\d,.]*))?", re.I)
_RETURN_WINDOW = re.compile(r"(\d{1,3})[\s-]*(?:day|days)\b[^.]{0,60}?\breturn|\breturn[^.]{0,60}?(\d{1,3})[\s-]*(?:day|days)\b", re.I)
_REVIEW_COUNT = re.compile(r"\b(\d[\d,]{0,6})\s+(?:customer\s+)?reviews?\b", re.I)


def _q(title: Any) -> str:
    value = clean_text(title, 70)
    return f"\"{value}\""


def _product_url(origin: str, product: dict) -> str:
    return f"{origin}/products/{product.get('handle', '')}"


def _finding(area: str, check: str, kind: str, severity: str, fact: str, principle: str,
             fix: str = "", evidence: list | None = None) -> dict:
    return {"area": area, "check": check, "kind": kind, "severity": severity,
            "fact": fact.rstrip("."), "principle": principle, "fix": fix,
            "evidence": [e for e in (evidence or []) if e][:5]}


def _money(amount: float | None, currency: str | None) -> str:
    if amount is None:
        return "unknown"
    code = normalize_currency(currency)
    symbol = CURRENCY_SYMBOLS.get(code or "", "")
    text = f"{amount:,.0f}" if float(amount).is_integer() else f"{amount:,.2f}"
    if symbol:
        return f"{symbol} {text}" if symbol[-1].isalpha() or symbol.endswith(".") else f"{symbol}{text}"
    return f"{code} {text}" if code else text


def catalogue_facts(snapshot: StorefrontSnapshot, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    live = [p for p in snapshot.products if p.get("variants")]
    prices, newest = [], None
    for product in live:
        available = [v for v in product["variants"] if v.get("available") is True]
        values = [float(v["price"]) for v in available if _is_number(v.get("price")) and float(v["price"]) > 0]
        if values:
            prices.append(min(values))
        stamp = _parse_time(product.get("published_at") or product.get("created_at"))
        if stamp and (newest is None or stamp > newest):
            newest = stamp
    currency = snapshot.meta.get("currency")
    return {
        "products": len(live),
        "catalogue_truncated": snapshot.catalogue_truncated,
        "currency": currency,
        "typical_price": _money(statistics.median(prices), currency) if prices else None,
        "typical_price_value": statistics.median(prices) if prices else None,
        "price_range": [_money(min(prices), currency), _money(max(prices), currency)] if prices else None,
        "days_since_newest_product": (now - newest).days if newest else None,
        "ships_to_countries": len(snapshot.meta.get("ships_to_countries") or []) or None,
        "country": snapshot.meta.get("country"),
        "city": clean_text(snapshot.meta.get("city"), 60) or None,
        "product_types": sorted({clean_text(p.get("product_type"), 40) for p in live if p.get("product_type")})[:12],
        "vendors": sorted({clean_text(p.get("vendor"), 40) for p in live if p.get("vendor")})[:6],
    }


def _is_number(value: Any) -> bool:
    try:
        float(value)
        return True
    except (TypeError, ValueError):
        return False


def _parse_time(value: Any) -> datetime | None:
    try:
        stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return stamp if stamp.tzinfo else stamp.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def evaluate(snapshot: StorefrontSnapshot, now: datetime | None = None) -> dict:
    """Run every principle; returns {"issues", "strengths", "not_checked", "facts"}."""
    origin = snapshot.origin
    facts = catalogue_facts(snapshot, now)
    findings: list[dict] = []
    not_checked: list[str] = []
    live = [p for p in snapshot.products if p.get("variants")]
    total = len(live)
    home = snapshot.homepage
    product_page = snapshot.product_page
    used_examples: set[str] = set()

    def pick(products: list) -> dict:
        for product in products:
            if product.get("handle") not in used_examples:
                used_examples.add(product.get("handle"))
                return product
        return products[0]

    # ── Catalogue ──────────────────────────────────────────────────────────
    if total:
        sold_out, gaps, zero, on_sale, one_photo, no_photo, thin = [], [], [], [], [], [], []
        images = alt_missing = 0
        for product in live:
            variants = product["variants"]
            available = [v for v in variants if v.get("available") is True]
            unavailable = [v for v in variants if v.get("available") is False]
            if not available:
                sold_out.append(product)
            elif unavailable and len(variants) >= 2:
                gaps.append((product, unavailable))
            text = f"{product.get('title', '')} {product.get('product_type', '')} {' '.join(product.get('tags') or [])}"
            if available and any(_is_number(v.get("price")) and float(v["price"]) == 0 for v in available) \
                    and not re.search(r"gift ?card|sample|free|swatch|donat|insurance|protection|e-?gift", text, re.I):
                zero.append(product)
            if any(_is_number(v.get("compare_at_price")) and _is_number(v.get("price"))
                   and float(v["compare_at_price"]) > float(v["price"]) for v in available):
                on_sale.append(product)
            photos = product.get("images") or []
            (no_photo if not photos else one_photo if len(photos) == 1 else []).append(product)
            images += len(photos)
            alt_missing += sum(1 for image in photos if not str(image.get("alt") or "").strip())
            if len(html_words(product.get("body_html"))) < 20:
                thin.append(product)

        if zero:
            first = pick(zero)
            findings.append(_finding(
                "catalogue", "zero_price", "issue", "high",
                f"{_q(first.get('title'))} shows a price of {_money(0, facts['currency'])} and can be added to cart",
                "A buyable item at zero is usually a pricing mistake, and anyone can check it out free.",
                "Check the variant price in Shopify admin, or hide the product until it is priced.",
                [_product_url(origin, p) for p in zero]))
        if gaps:
            gaps.sort(key=lambda entry: len(entry[1]), reverse=True)
            product, missing = gaps[0]
            used_examples.add(product.get("handle"))
            names = [clean_text(v.get("title"), 30) for v in missing][:3]
            more = len(missing) - len(names)
            others = f", and {len(gaps) - 1} other product{'s' if len(gaps) > 2 else ''} {'have' if len(gaps) > 2 else 'has'} the same kind of gap" if len(gaps) > 1 else ""
            findings.append(_finding(
                "catalogue", "variant_gaps", "issue", "high" if len(gaps) / total >= 0.1 else "medium",
                f"{_q(product.get('title'))} is sold out in {', '.join(names)}{f' and {more} more' if more > 0 else ''} "
                f"while other options are still in stock{others}",
                "Shoppers who want a missing size or colour rarely ask; they leave quietly.",
                "Add a back-in-stock signup on sold-out options so those shoppers can be told when it returns.",
                [_product_url(origin, entry[0]) for entry in gaps]))
        share = round(100 * len(sold_out) / total)
        if len(sold_out) >= 3 or (sold_out and share >= 5):
            first = pick(sold_out)
            findings.append(_finding(
                "catalogue", "sold_out_products", "issue", "high" if share >= 15 else "medium",
                f"{len(sold_out)} of {total} products ({share}%) are fully sold out but still live, like {_q(first.get('title'))}",
                "Sold-out products in collections and search send shoppers into dead ends.",
                "Sort sold-out items to the end of collections, or add a back-in-stock signup.",
                [_product_url(origin, p) for p in sold_out]))
        if no_photo:
            first = pick(no_photo)
            findings.append(_finding(
                "product_pages", "no_photos", "issue", "high",
                f"{len(no_photo)} product{'s have' if len(no_photo) > 1 else ' has'} no photo, for example {_q(first.get('title'))}",
                "People rarely buy what they cannot see.",
                "Add at least 3 photos: the product alone, a detail shot, and the product in use or on a person.",
                [_product_url(origin, p) for p in no_photo]))
        photo_share = round(100 * len(one_photo) / total)
        if len(one_photo) >= 2 and photo_share >= 15:
            first = pick(one_photo)
            findings.append(_finding(
                "product_pages", "single_photo", "issue", "medium",
                f"{len(one_photo)} of {total} products have only one photo, for example {_q(first.get('title'))}",
                "Online shoppers judge size, texture and quality from photos alone; one shot leaves them guessing.",
                "Add detail, scale and lifestyle shots, starting with the best sellers.",
                [_product_url(origin, p) for p in one_photo]))
        elif total >= 5 and photo_share < 5 and not no_photo:
            findings.append(_finding("product_pages", "photo_depth", "strength", "low",
                                     "Almost every product has several photos",
                                     "Multiple angles answer the questions shoppers cannot ask in person."))
        thin_share = round(100 * len(thin) / total)
        if len(thin) >= 2 and thin_share >= 15:
            first = pick(thin)
            findings.append(_finding(
                "product_pages", "thin_descriptions", "issue", "medium",
                f"{len(thin)} of {total} products have a description under 20 words, such as {_q(first.get('title'))}",
                "A description is the sales assistant: fit, materials, what's included, care and who it's for.",
                "Write 3 to 5 short lines per product covering those points, best sellers first.",
                [_product_url(origin, p) for p in thin]))
        if images >= 5:
            alt_share = round(100 * alt_missing / images)
            if alt_share >= 50:
                findings.append(_finding(
                    "discovery", "missing_alt_text", "issue", "low",
                    f"{alt_share}% of product photos have no alt text",
                    "Alt text is what Google Images and screen readers use to understand a photo.",
                    "Add a short plain description to each product photo in Shopify admin."))
        sale_share = round(100 * len(on_sale) / total)
        if total >= 10 and sale_share >= 60:
            findings.append(_finding(
                "catalogue", "heavy_discounting", "issue", "low",
                f"{sale_share}% of products are marked down right now",
                "When nearly everything is always on sale, shoppers learn to wait for the next deal.",
                "Keep discounts to a defined range or event so full price stays credible.",
                [_product_url(origin, p) for p in on_sale]))
        days = facts["days_since_newest_product"]
        if total >= 5 and days is not None and days >= 90:
            findings.append(_finding(
                "catalogue", "stale_catalogue", "issue", "low",
                f"The newest product went live about {days} days ago",
                "Returning visitors need a reason to come back; a catalogue that never changes gives them none.",
                "Plan a small regular drop: a new colour, a bundle or a limited edition."))
    else:
        not_checked.append("catalogue (the store does not publish its product feed)")

    # ── Product media: video and 3D ───────────────────────────────────────
    if snapshot.product_media:
        with_video = [handle for handle, media in snapshot.product_media.items()
                      if any(str(m.get("media_type")) in {"video", "external_video", "model"} for m in media)]
        checked = len(snapshot.product_media)
        if with_video:
            findings.append(_finding("product_pages", "product_video", "strength", "low",
                                     f"{len(with_video)} of the {checked} product pages I opened include video or 3D",
                                     "Video shows movement, scale and texture better than photos."))
        else:
            findings.append(_finding(
                "product_pages", "no_product_video", "issue", "low",
                f"None of the {checked} product pages I opened has a video",
                "A short clip of the product in use answers fit and quality questions photos cannot.",
                "Start with a 10 to 20 second phone video on the top 3 products.",
                [f"{origin}/products/{handle}" for handle in list(snapshot.product_media)[:3]]))

    # ── Product page trust and information ────────────────────────────────
    if product_page and product_page.status == "available":
        page_text = product_page.text.lower()
        review_apps = snapshot.apps.get("reviews") or []
        review_count = _REVIEW_COUNT.search(product_page.text)
        if review_apps or review_count:
            detail = f" ({review_count.group(0)})" if review_count else ""
            findings.append(_finding("trust", "reviews_present", "strength", "medium",
                                     f"Customer reviews are shown on product pages{detail}",
                                     "Reviews are the strongest trust signal a new visitor has."))
        else:
            findings.append(_finding(
                "trust", "no_reviews", "issue", "high",
                "I could not find customer reviews on the product page I opened",
                "First-time visitors look for proof that other people bought and liked it.",
                "Add a reviews app and ask recent customers for a review by email after delivery.",
                [product_page.url]))
        option_names = " ".join(str(o.get("name", "")) for p in live[:30] for o in (p.get("options") or []))
        if re.search(r"\bsize\b", option_names, re.I):
            if re.search(r"size\s?(?:guide|chart)|fit guide|sizing", page_text):
                findings.append(_finding("product_pages", "size_guide", "strength", "low",
                                         "Product pages link to a size guide",
                                         "Sizing doubt is a top reason shoppers hesitate on clothing."))
            else:
                findings.append(_finding(
                    "product_pages", "no_size_guide", "issue", "medium",
                    "Products are sold in sizes, but the product page I opened shows no size guide",
                    "Sizing doubt is a top reason clothing shoppers hesitate or return items.",
                    "Add a size chart with measurements, and a line on fit (true to size, runs small).",
                    [product_page.url]))
        if not re.search(r"\b(?:shipping|delivery|dispatch|ships)\b", page_text):
            findings.append(_finding(
                "product_pages", "no_delivery_info", "issue", "medium",
                "The product page I opened says nothing about shipping or delivery times",
                "Delivery cost and timing are top questions at the moment of decision.",
                "Add one line near the add-to-cart button: delivery time, cost or free-shipping threshold.",
                [product_page.url]))
    else:
        not_checked.append("product page details (no product page could be opened)")

    # ── Homepage ──────────────────────────────────────────────────────────
    if home and home.status == "available":
        h1s = [text for tag, text in home.headings if tag == "h1"]
        store_name = snapshot.name.lower()
        meaningful = [h for h in h1s if h.lower().strip() not in {store_name, "", "home"} and len(h.split()) >= 2]
        if meaningful:
            findings.append(_finding("homepage", "headline", "strength", "low",
                                     f"The homepage headline reads: \"{meaningful[0][:90]}\"",
                                     "A clear headline tells a new visitor what you sell within seconds."))
        else:
            findings.append(_finding(
                "homepage", "no_headline", "issue", "medium",
                "The homepage has no headline that says what the store sells" +
                (f" (the main heading is just \"{h1s[0][:60]}\")" if h1s else ""),
                "New visitors decide in seconds whether they are in the right place.",
                "Add one short line near the top: what you sell, for whom, and what makes it different.",
                [home.url]))
        if not home.meta.get("viewport"):
            findings.append(_finding(
                "homepage", "no_mobile_viewport", "issue", "high",
                "The homepage has no mobile viewport setting",
                "Most store traffic is on phones; without it pages can render zoomed out.",
                "Check the theme's layout file includes a viewport meta tag.", [home.url]))
        if home.email_inputs or snapshot.apps.get("email_capture"):
            findings.append(_finding("homepage", "email_capture", "strength", "low",
                                     "The store collects email addresses"
                                     + (f" ({', '.join(snapshot.apps['email_capture'])})" if snapshot.apps.get("email_capture") else ""),
                                     "Email lets you reach shoppers who browse today and buy later."))
        else:
            findings.append(_finding(
                "homepage", "no_email_capture", "issue", "medium",
                "I could not find an email signup on the homepage",
                "Most first-time visitors do not buy on the first visit; email is how you reach them again.",
                "Add a footer signup or a gentle pop-up with a clear reason to join.", [home.url]))
        if not home.description:
            findings.append(_finding(
                "discovery", "no_meta_description", "issue", "low",
                "The homepage has no meta description",
                "Google shows it under your link in search results; without one it picks random text.",
                "Write a one-sentence description in Online Store > Preferences.", [home.url]))
        free_shipping = _FREE_SHIPPING.search(home.text)
        if free_shipping:
            threshold = free_shipping.group(2)
            findings.append(_finding("trust", "free_shipping_message", "strength", "low",
                                     "The homepage promotes free shipping"
                                     + (f" over {(free_shipping.group(1) or '').strip()}{threshold}" if threshold else ""),
                                     "Clear shipping costs up front reduce surprises at checkout."))
    else:
        not_checked.append("homepage (it could not be read)")

    # ── Trust pages ───────────────────────────────────────────────────────
    refund = snapshot.pages.get("refund_policy")
    if refund:
        window = _RETURN_WINDOW.search(refund.text)
        days = next((group for group in (window.groups() if window else ()) if group), None)
        findings.append(_finding("trust", "refund_policy", "strength", "low",
                                 "A refund policy is published" + (f" ({days}-day returns)" if days else ""),
                                 "A clear returns promise lowers the risk of buying from a new store."))
    elif snapshot.is_shopify:
        findings.append(_finding(
            "trust", "no_refund_policy", "issue", "high",
            "I could not find a published refund policy",
            "Shoppers check returns before buying from a store they do not know.",
            "Add one in Settings > Policies and link it in the footer and on product pages.",
            [f"{origin}/policies/refund-policy"]))
    if "about" in snapshot.pages:
        findings.append(_finding("trust", "about_page", "strength", "low",
                                 "The store has an About page",
                                 "A real story and real people make a small brand feel safe to buy from."))
    elif home and home.status == "available":
        findings.append(_finding(
            "trust", "no_about_page", "issue", "low",
            "I could not find an About or Our Story page linked from the homepage",
            "Shoppers who have never heard of a brand look for who is behind it.",
            "Add a short page with the founder story and a photo, and link it in the menu or footer."))
    has_contact = "contact" in snapshot.pages or snapshot.social.get("email") or snapshot.apps.get("chat")
    if home and home.status == "available" and not has_contact:
        findings.append(_finding(
            "trust", "no_contact", "issue", "medium",
            "I could not find a contact page, email address or chat on the homepage",
            "An easy way to ask a question is a basic trust signal.",
            "Link a contact page in the footer, and consider Shopify Inbox chat."))

    # ── Payments ──────────────────────────────────────────────────────────
    bnpl = snapshot.apps.get("bnpl") or []
    typical = facts.get("typical_price_value")
    if snapshot.meta.get("offers_shop_pay_installments") is True or bnpl:
        findings.append(_finding("payments", "installments", "strength", "low",
                                 "Customers can pay in instalments"
                                 + (f" ({', '.join(bnpl)})" if bnpl else " (Shop Pay Installments)"),
                                 "Splitting payments makes higher-priced items easier to say yes to."))
    elif snapshot.meta.get("offers_shop_pay_installments") is False \
            and str(snapshot.meta.get("country") or "").upper() in INSTALLMENT_COUNTRIES \
            and facts.get("currency") in {"USD", "CAD"} and typical and typical >= 50:
        findings.append(_finding(
            "payments", "installments_off", "issue", "medium",
            f"Shop Pay Installments does not appear to be on, and the typical product is around {facts['typical_price']}",
            "Pay-in-4 options help hesitant shoppers on higher-priced items.",
            "Turn it on in Settings > Payments > Shopify Payments if the store is eligible."))

    # ── Discovery: social presence on the site ────────────────────────────
    networks = [network for network in snapshot.social if network != "email"]
    if home and home.status == "available":
        if networks:
            findings.append(_finding("discovery", "social_links", "strength", "low",
                                     "The site links to " + ", ".join(
                                         f"{_NETWORK_NAMES.get(network, network.title())} ({snapshot.social[network][0]})"
                                         for network in networks[:4]),
                                     "Social proof and content help shoppers check a brand is real and active."))
        else:
            findings.append(_finding(
                "discovery", "no_social_links", "issue", "low",
                "The homepage does not link to any social media accounts",
                "Shoppers often check a brand's Instagram or TikTok before buying.",
                "Link your active accounts in the footer."))

    issues = sorted([f for f in findings if f["kind"] == "issue"],
                    key=lambda f: SEVERITY_RANK[f["severity"]], reverse=True)
    strengths = [f for f in findings if f["kind"] == "strength"]
    return {"issues": issues, "strengths": strengths, "not_checked": not_checked, "facts": facts}
