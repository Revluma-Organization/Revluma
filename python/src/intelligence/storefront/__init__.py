"""Public storefront reading for Rev: fetch, read, run 5-pillar v2 diagnostics, review.

Only public pages are read, through an SSRF-safe fetcher. Nothing is changed
on any store, and page content is treated as untrusted data.
"""
from .diagnostics import compute_pillar_scores, run_storefront_diagnostics
from .intent import detect_storefront_request, extract_store_urls
from .principles import evaluate
from .reader import StorefrontSnapshot, read_storefront
from .review import compose_review, review_payload, review_storefronts

__all__ = [
    "StorefrontSnapshot", "compose_review", "compute_pillar_scores", "detect_storefront_request",
    "evaluate", "extract_store_urls", "read_storefront", "review_payload", "review_storefronts",
    "run_storefront_diagnostics",
]
