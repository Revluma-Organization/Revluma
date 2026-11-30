"""Choose and download the storefront media Rev looks at, listens to and watches.

Budgeted so one review stays affordable and inside provider request limits:
up to 6 images (homepage hero and product photos from different products),
one product video and one audio clip. Shopify CDN images are requested at a
modest width; videos use the smallest rendition. YouTube embeds are passed by
URL (Gemini can watch public YouTube videos) instead of being downloaded.
"""
from __future__ import annotations

import base64
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Callable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from .public_fetch import FetchBlocked, FetchFailed, FetchResult, public_get
from .reader import StorefrontSnapshot, clean_text

MAX_IMAGES = 6
MAX_IMAGE_BYTES = 1_500_000
MAX_VIDEO_BYTES = 9_000_000
MAX_AUDIO_BYTES = 5_000_000
MAX_TOTAL_BYTES = 16_000_000   # stays under the provider's inline request limit
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
VIDEO_TYPES = {"video/mp4", "video/webm", "video/quicktime"}
AUDIO_TYPES = {"audio/mpeg", "audio/mp3", "audio/mp4", "audio/aac", "audio/wav", "audio/x-wav", "audio/ogg", "audio/webm"}
_SKIP_IMAGE = re.compile(r"logo|icon|favicon|sprite|badge|payment|flag|placeholder|spinner|\.svg(?:\?|$)", re.I)
_YOUTUBE_ID = re.compile(r"(?:youtube(?:-nocookie)?\.com/embed/|youtu\.be/|youtube\.com/watch\?v=)([A-Za-z0-9_-]{11})")


def sized(url: str, width: int = 768) -> str:
    """Ask the Shopify CDN for a smaller rendition; other hosts are untouched."""
    parts = urlsplit(url)
    if not (parts.hostname or "").endswith(("cdn.shopify.com", "shopify.com")) and "/cdn/shop/" not in parts.path:
        return url
    query = [(k, v) for k, v in parse_qsl(parts.query) if k not in {"width", "height", "crop"}]
    query.append(("width", str(width)))
    return urlunsplit(("https", parts.netloc, parts.path, urlencode(query), ""))


def plan_media(snapshot: StorefrontSnapshot) -> list[dict]:
    """Ordered candidates: {kind, url, label, source}. Nothing is fetched here."""
    plan: list[dict] = []
    seen: set[str] = set()

    def add(kind: str, url: str | None, label: str, source: str, **extra) -> None:
        if not url:
            return
        if url.startswith("//"):
            url = "https:" + url
        key = re.sub(r"[?#].*$", "", url)
        if key in seen or not url.startswith("https://"):
            return
        seen.add(key)
        plan.append({"kind": kind, "url": url, "label": label, "source": source, **extra})

    home = snapshot.homepage
    if home:
        add("image", home.meta.get("og:image"), "homepage share image (what links to the store show)", home.url)
        hero = [img for img in home.images if not _SKIP_IMAGE.search(img["url"] + " " + img.get("alt", ""))]
        for image in hero[:2]:
            add("image", sized(image["url"], 1024), "homepage image" + (f" (alt: {image['alt'][:60]})" if image.get("alt") else " (no alt text)"), home.url)
    for product in [p for p in snapshot.products if p.get("variants") and p.get("images")][:8]:
        if sum(1 for item in plan if item["kind"] == "image") >= MAX_IMAGES:
            break
        image = product["images"][0]
        add("image", sized(str(image.get("src") or "")), f"main photo of product {clean_text(product.get('title'), 60)!r}",
            f"{snapshot.origin}/products/{product.get('handle')}")
    images = [item for item in plan if item["kind"] == "image"][:MAX_IMAGES]
    plan = [item for item in plan if item["kind"] != "image"] + images

    video_added = False
    for handle, media in snapshot.product_media.items():
        for entry in media:
            media_type = str(entry.get("media_type") or "")
            if media_type == "video":
                sources = [s for s in entry.get("sources") or [] if str(s.get("mime_type") or s.get("format") or "").find("mp4") >= 0]
                sources.sort(key=lambda s: int(s.get("height") or s.get("width") or 10_000))
                if sources:
                    add("video", sources[0].get("url"), f"product video on {handle}", f"{snapshot.origin}/products/{handle}",
                        mime_type="video/mp4")
                    video_added = True
            elif media_type == "external_video" and str(entry.get("host") or "").lower() == "youtube":
                add("youtube", f"https://www.youtube.com/watch?v={entry.get('external_id')}",
                    f"YouTube video on product {handle}", f"{snapshot.origin}/products/{handle}")
                video_added = True
            if video_added:
                break
        if video_added:
            break
    if not video_added and home:
        for video in home.videos:
            match = _YOUTUBE_ID.search(video["url"])
            if match:
                add("youtube", f"https://www.youtube.com/watch?v={match.group(1)}", "homepage YouTube video", home.url)
                break
            if video["kind"] == "file" and re.search(r"\.(?:mp4|webm|mov)(?:\?|$)", video["url"], re.I):
                add("video", video["url"], "homepage video", home.url, mime_type="video/mp4")
                break
    for page in [home, snapshot.product_page]:
        if page is None:
            continue
        for clip in page.audio:
            if clip["kind"] == "file":
                add("audio", clip["url"], "audio on " + ("homepage" if page is home else "product page"), page.url)
                break
    return plan


def download_media(plan: list[dict], *, get: Callable[..., FetchResult] = public_get,
                   timeout: float = 8.0) -> tuple[list[dict], list[dict]]:
    """Fetch planned media. Returns (provider_parts, manifest).

    ``provider_parts`` entries are ``{"mime_type", "data"}`` (base64) or
    ``{"mime_type", "file_uri"}``; ``manifest`` describes each part in order
    (label, source page, status) so the model can refer to "Image 2".
    """
    limits = {"image": MAX_IMAGE_BYTES, "video": MAX_VIDEO_BYTES, "audio": MAX_AUDIO_BYTES}

    def fetch(item: dict):
        if item["kind"] == "youtube":
            return item, None, "by_url"
        try:
            result = get(item["url"], accept="image/*,video/*,audio/*", timeout=timeout, max_bytes=limits[item["kind"]])
        except FetchFailed as exc:
            return item, None, "too_large" if exc.code == "response_too_large" else "unavailable"
        except FetchBlocked:
            return item, None, "blocked"
        except Exception:
            return item, None, "unavailable"
        if not (200 <= result.status < 300):
            return item, None, "unavailable"
        return item, result, "ok"

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(fetch, plan))
    parts, manifest, total = [], [], 0
    for item, result, status in results:
        entry = {"kind": item["kind"], "label": item["label"], "source": item["source"], "url": item["url"]}
        if status == "by_url":
            parts.append({"mime_type": "video/*", "file_uri": item["url"]})
            manifest.append({**entry, "status": "attached"})
            continue
        if result is None:
            manifest.append({**entry, "status": status})
            continue
        mime = result.content_type or item.get("mime_type", "")
        allowed = {"image": IMAGE_TYPES, "video": VIDEO_TYPES, "audio": AUDIO_TYPES}[item["kind"]]
        if mime == "audio/mp3":
            mime = "audio/mpeg"
        if mime not in allowed or total + len(result.body) > MAX_TOTAL_BYTES:
            manifest.append({**entry, "status": "skipped_format_or_budget"})
            continue
        total += len(result.body)
        parts.append({"mime_type": mime, "data": base64.b64encode(result.body).decode("ascii")})
        manifest.append({**entry, "status": "attached", "bytes": len(result.body)})
    return parts, manifest
