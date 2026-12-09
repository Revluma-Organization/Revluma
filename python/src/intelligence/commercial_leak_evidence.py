"""Tenant-scoped discount drain & payment-decline evidence for Rev Intelligence.

Reads strictly non-cancelled, non-test ``orders`` and ``order_transactions``
inside the authenticated organization's active stores. Currencies are never
mixed, customer PII (emails/names/phones) is never returned, and missing sync
records remain unknown rather than zero.
"""
from __future__ import annotations

from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from .evidence import (
    STATUS_AVAILABLE,
    STATUS_PARTIAL,
    STATUS_UNAVAILABLE,
    UNIT_COUNT,
    UNIT_CURRENCY,
    UNIT_RATIO,
    UNIT_RECORD,
    decimal_value,
    ensure_utc,
    evidence_item,
    money,
    normalize_currency,
    period,
    previous_period,
    utc_now,
)
from .query import safe_query
from .revenue_evidence import ACTIVE_STORE_STATUSES, EXCLUDED_ORDER_STATUSES

_STORE_FILTER = (
    "s.organization_id = :org_id AND s.status IN ("
    + ", ".join("'" + status + "'" for status in ACTIVE_STORE_STATUSES)
    + ")"
)
_NOT_CANCELLED = (
    "(o.recovery_status IS NULL OR o.recovery_status NOT IN ("
    + ", ".join("'" + status + "'" for status in EXCLUDED_ORDER_STATUSES)
    + "))"
)


def _row(row: Any, key: str, default: Any = None) -> Any:
    try:
        return row[key]
    except (KeyError, IndexError, TypeError):
        return getattr(row, key, default)


def _ratio(num: Decimal | int, den: Decimal | int) -> float | None:
    d_num = Decimal(str(num))
    d_den = Decimal(str(den))
    if d_den <= 0:
        return None
    return float((d_num / d_den).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


def _load_coverage_complete(db: Any, org_id: str, start: datetime, end: datetime) -> bool:
    rows, err = safe_query(db, f"""
        SELECT c.coverage_start, c.coverage_end
        FROM intelligence_order_coverage c
        JOIN stores s ON s.id = c.store_id
        WHERE {_STORE_FILTER}
    """, {"org_id": org_id})
    if err or not rows:
        return False
    for row in rows:
        cs, ce = _row(row, "coverage_start"), _row(row, "coverage_end")
        if isinstance(cs, datetime) and isinstance(ce, datetime):
            if ensure_utc(cs) <= start and ensure_utc(ce) >= end:
                return True
    return False


def retrieve_commercial_leak_evidence(
    org_id: str,
    db: Any,
    *,
    start: datetime,
    end: datetime,
    now: datetime | None = None,
    timezone: str = "UTC",
    compare: bool = False,
    comparison_start: datetime | None = None,
    comparison_end: datetime | None = None,
) -> dict[str, Any]:
    """Retrieve currency-separated discount drain and gateway payment decline metrics."""
    now = ensure_utc(now or utc_now(), field="now")
    start = ensure_utc(start, field="start")
    end = ensure_utc(end, field="end")
    window = period(start, end, timezone_label=timezone or "UTC")

    warnings: list[str] = []
    limitations: list[str] = []
    items: list[dict[str, Any]] = []

    covered = _load_coverage_complete(db, org_id, start, end)
    cov = {
        "status": "complete" if covered else "partial",
        "period_status": "covered" if covered else "partial",
        "complete": covered,
        "source": "intelligence_order_coverage",
        "note": "Order window certified." if covered else "Order window coverage is partial or uncertified.",
    }
    freshness = {
        "state": "fresh" if covered else "unknown",
        "as_of": iso_now(now),
        "age_seconds": 0.0 if covered else None,
        "policy": "order-ledger-window",
        "note": "Derived from stored Shopify orders and payment transactions.",
    }

    disc_rows, disc_err = safe_query(db, f"""
        SELECT o.currency,
               COUNT(*) AS total_orders,
               COUNT(*) FILTER (WHERE COALESCE(o.discount_amount, 0) > 0 OR o.coupon_used IS TRUE) AS discounted_orders,
               COALESCE(SUM(o.discount_amount), 0) AS discount_total,
               COALESCE(SUM(o.total), 0) AS net_total,
               COALESCE(SUM(o.subtotal), 0) AS subtotal_total
        FROM orders o
        JOIN stores s ON s.id = o.store_id
        WHERE {_STORE_FILTER}
          AND o.ordered_at >= :start AND o.ordered_at < :end
          AND {_NOT_CANCELLED}
          AND o.test_flag IS NOT TRUE
        GROUP BY o.currency
        ORDER BY o.currency
    """, {"org_id": org_id, "start": start, "end": end})
    if disc_err:
        warnings.append("discount_leak_query_failed")

    for row in disc_rows or []:
        currency = normalize_currency(_row(row, "currency"))
        if not currency:
            continue
        total_orders = int(_row(row, "total_orders") or 0)
        discounted = int(_row(row, "discounted_orders") or 0)
        disc_total = decimal_value(_row(row, "discount_total")) or Decimal("0")
        net_total = decimal_value(_row(row, "net_total")) or Decimal("0")
        sub_total = decimal_value(_row(row, "subtotal_total")) or Decimal("0")
        if total_orders <= 0:
            continue

        status = STATUS_AVAILABLE if covered else STATUS_PARTIAL
        items.append(evidence_item(
            "discounted_order_count", label=f"Discounted orders ({currency})",
            value=discounted, unit=UNIT_COUNT, currency=currency, window=window,
            source="orders", discriminator=currency, domain="revenue",
            definition="Non-cancelled, non-test orders with a recorded discount amount or coupon code.",
            coverage=cov, freshness=freshness, status=status,
        ))
        share = _ratio(discounted, total_orders)
        if share is not None:
            items.append(evidence_item(
                "discounted_order_share", label=f"Share of orders using discounts ({currency})",
                value=share, unit=UNIT_RATIO, currency=currency, window=window,
                source="orders", discriminator=currency, domain="revenue",
                definition="Discounted non-cancelled orders divided by total non-cancelled orders in currency.",
                coverage=cov, freshness=freshness, status=status,
            ))
        items.append(evidence_item(
            "discount_drain_amount", label=f"Recorded order discount total ({currency})",
            value=disc_total, unit=UNIT_CURRENCY, currency=currency, window=window,
            source="orders", discriminator=currency, domain="revenue",
            definition="Sum of order-level discount amounts on non-cancelled, non-test orders.",
            coverage=cov, freshness=freshness, status=status,
            measurement={
                "amount": money(disc_total), "currency": currency, "interpretation": "gross",
                "tax": "unknown", "shipping": "unknown", "discounts": "included",
                "refunds": "unknown", "cancellations": "excluded",
                "numerator": None, "denominator": None,
                "formula": "SUM(orders.discount_amount) for non-cancelled non-test orders",
            },
        ))
        gross_before_disc = (sub_total if sub_total > 0 else net_total) + disc_total
        disc_rate = _ratio(disc_total, gross_before_disc)
        if disc_rate is not None:
            items.append(evidence_item(
                "discount_rate_of_gross", label=f"Discount share of pre-discount merchandise value ({currency})",
                value=disc_rate, unit=UNIT_RATIO, currency=currency, window=window,
                source="orders", discriminator=currency, domain="revenue",
                definition="Total discount value divided by subtotal plus discounts.",
                coverage=cov, freshness=freshness, status=status,
            ))

    coupon_rows, _coupon_err = safe_query(db, f"""
        SELECT o.currency,
               UPPER(TRIM(o.coupon_code)) AS coupon_code,
               COUNT(*) AS order_count,
               COALESCE(SUM(o.discount_amount), 0) AS discount_total
        FROM orders o
        JOIN stores s ON s.id = o.store_id
        WHERE {_STORE_FILTER}
          AND o.ordered_at >= :start AND o.ordered_at < :end
          AND {_NOT_CANCELLED}
          AND o.test_flag IS NOT TRUE
          AND o.coupon_code IS NOT NULL AND TRIM(o.coupon_code) <> ''
        GROUP BY o.currency, UPPER(TRIM(o.coupon_code))
        ORDER BY discount_total DESC
        LIMIT 8
    """, {"org_id": org_id, "start": start, "end": end})
    if coupon_rows:
        top_coupons = [
            {
                "code": str(_row(r, "coupon_code") or "")[:40],
                "currency": normalize_currency(_row(r, "currency")),
                "orders": int(_row(r, "order_count") or 0),
                "discount_amount": money(_row(r, "discount_total")),
            }
            for r in coupon_rows if normalize_currency(_row(r, "currency"))
        ]
        if top_coupons:
            items.append(evidence_item(
                "top_coupon_codes", label="Top coupon codes by recorded discount volume",
                value=top_coupons[:6], unit=UNIT_RECORD, window=window,
                source="orders", domain="revenue",
                definition="Aggregate discount codes sorted by total discount amount (no customer PII).",
                coverage=cov, freshness=freshness,
                status=STATUS_AVAILABLE if covered else STATUS_PARTIAL,
            ))

    # Payment failures / gateway declines
    txn_rows, txn_err = safe_query(db, f"""
        SELECT COALESCE(NULLIF(t.currency, ''), o.currency) AS currency,
               COUNT(*) AS attempts,
               COUNT(*) FILTER (WHERE UPPER(t.status) IN ('FAILURE', 'ERROR')) AS failed_attempts,
               COALESCE(SUM(t.amount) FILTER (WHERE UPPER(t.status) IN ('FAILURE', 'ERROR')), 0) AS failed_amount
        FROM order_transactions t
        JOIN orders o ON o.store_id = t.store_id AND o.external_order_id = t.external_order_id
        JOIN stores s ON s.id = o.store_id
        WHERE {_STORE_FILTER}
          AND UPPER(t.kind) IN ('SALE', 'AUTHORIZATION', 'CAPTURE')
          AND COALESCE(t.processed_at, t.created_at) >= :start
          AND COALESCE(t.processed_at, t.created_at) < :end
          AND {_NOT_CANCELLED}
          AND o.test_flag IS NOT TRUE
        GROUP BY COALESCE(NULLIF(t.currency, ''), o.currency)
        ORDER BY 1
    """, {"org_id": org_id, "start": start, "end": end})
    if txn_err:
        warnings.append("payment_transaction_query_failed")

    for row in txn_rows or []:
        currency = normalize_currency(_row(row, "currency"))
        if not currency:
            continue
        attempts = int(_row(row, "attempts") or 0)
        failed = int(_row(row, "failed_attempts") or 0)
        failed_amt = decimal_value(_row(row, "failed_amount")) or Decimal("0")
        if attempts <= 0:
            continue
        status = STATUS_AVAILABLE if covered else STATUS_PARTIAL
        items.append(evidence_item(
            "payment_attempt_count", label=f"Payment attempts ({currency})",
            value=attempts, unit=UNIT_COUNT, currency=currency, window=window,
            source="order_transactions", discriminator=currency, domain="finance",
            definition="Recorded SALE, AUTHORIZATION, and CAPTURE attempts on non-cancelled orders.",
            coverage=cov, freshness=freshness, status=status,
        ))
        items.append(evidence_item(
            "payment_failure_count", label=f"Failed payment attempts ({currency})",
            value=failed, unit=UNIT_COUNT, currency=currency, window=window,
            source="order_transactions", discriminator=currency, domain="finance",
            definition="Payment attempts with status FAILURE or ERROR; failed checkout attempts may be retrying or recovered later.",
            coverage=cov, freshness=freshness, status=status,
        ))
        fail_rate = _ratio(failed, attempts)
        if fail_rate is not None:
            items.append(evidence_item(
                "payment_failure_rate", label=f"Payment decline / error rate ({currency})",
                value=fail_rate, unit=UNIT_RATIO, currency=currency, window=window,
                source="order_transactions", discriminator=currency, domain="finance",
                definition="Failed payment attempts divided by total recorded payment attempts.",
                coverage=cov, freshness=freshness, status=status,
            ))
        if failed > 0:
            items.append(evidence_item(
                "payment_failed_attempt_amount", label=f"Failed payment attempt value ({currency})",
                value=failed_amt, unit=UNIT_CURRENCY, currency=currency, window=window,
                source="order_transactions", discriminator=currency, domain="finance",
                definition="Sum of failed payment attempt values (gross attempt exposure; excludes later successful retries).",
                coverage=cov, freshness=freshness, status=status,
                measurement={
                    "amount": money(failed_amt), "currency": currency, "interpretation": "affected",
                    "tax": "unknown", "shipping": "unknown", "discounts": "unknown",
                    "refunds": "unknown", "cancellations": "excluded",
                    "numerator": None, "denominator": None,
                    "formula": "SUM(order_transactions.amount) WHERE status IN ('FAILURE', 'ERROR')",
                },
            ))

    decline_rows, _dec_err = safe_query(db, f"""
        SELECT COALESCE(t.gateway, 'unknown') AS gateway,
               COALESCE(NULLIF(t.error_code, ''), 'unspecified') AS error_code,
               COALESCE(NULLIF(t.currency, ''), o.currency) AS currency,
               COUNT(*) AS decline_count
        FROM order_transactions t
        JOIN orders o ON o.store_id = t.store_id AND o.external_order_id = t.external_order_id
        JOIN stores s ON s.id = o.store_id
        WHERE {_STORE_FILTER}
          AND UPPER(t.kind) IN ('SALE', 'AUTHORIZATION', 'CAPTURE')
          AND UPPER(t.status) IN ('FAILURE', 'ERROR')
          AND COALESCE(t.processed_at, t.created_at) >= :start
          AND COALESCE(t.processed_at, t.created_at) < :end
          AND {_NOT_CANCELLED}
          AND o.test_flag IS NOT TRUE
        GROUP BY 1, 2, 3
        ORDER BY decline_count DESC
        LIMIT 8
    """, {"org_id": org_id, "start": start, "end": end})
    if decline_rows:
        declines = [
            {
                "gateway": str(_row(r, "gateway") or "unknown")[:60],
                "error_code": str(_row(r, "error_code") or "unspecified")[:64],
                "currency": normalize_currency(_row(r, "currency")),
                "count": int(_row(r, "decline_count") or 0),
            }
            for r in decline_rows
        ]
        items.append(evidence_item(
            "top_payment_decline_reasons", label="Top payment decline gateways & error codes",
            value=declines[:6], unit=UNIT_RECORD, window=window,
            source="order_transactions", domain="finance",
            definition="Most frequent gateway decline/error codes among failed payment attempts.",
            coverage=cov, freshness=freshness,
            status=STATUS_AVAILABLE if covered else STATUS_PARTIAL,
        ))

    comparison: dict[str, Any] | None = None
    comparison_items: list[dict[str, Any]] = []
    if compare:
        if comparison_start is not None and comparison_end is not None:
            comp_start = ensure_utc(comparison_start, field="comparison_start")
            comp_end = ensure_utc(comparison_end, field="comparison_end")
        else:
            comp_start, comp_end = previous_period(start, end)
        prev_disc, _ = safe_query(db, f"""
            SELECT o.currency,
                   COUNT(*) AS total_orders,
                   COALESCE(SUM(o.discount_amount), 0) AS discount_total
            FROM orders o
            JOIN stores s ON s.id = o.store_id
            WHERE {_STORE_FILTER}
              AND o.ordered_at >= :start AND o.ordered_at < :end
              AND {_NOT_CANCELLED}
              AND o.test_flag IS NOT TRUE
            GROUP BY o.currency
        """, {"org_id": org_id, "start": comp_start, "end": comp_end})
        if prev_disc:
            comp_window = period(comp_start, comp_end, label="previous period", timezone_label=timezone or "UTC")
            comp_covered = _load_coverage_complete(db, org_id, comp_start, comp_end)
            comp_status = STATUS_AVAILABLE if comp_covered else STATUS_PARTIAL
            changes: list[dict[str, Any]] = []
            for row in prev_disc:
                currency = normalize_currency(_row(row, "currency"))
                prev_amt = decimal_value(_row(row, "discount_total")) or Decimal("0")
                if not currency or int(_row(row, "total_orders") or 0) <= 0:
                    continue
                prev_item = evidence_item(
                    "discount_drain_amount", label=f"Previous period discounts ({currency})",
                    value=prev_amt, unit=UNIT_CURRENCY, currency=currency, window=comp_window,
                    source="orders", discriminator=currency, domain="revenue",
                    definition="Sum of order-level discount amounts on non-cancelled orders in comparison period.",
                    status=comp_status,
                )
                comparison_items.append(prev_item)
                cur_item = next((i for i in items if i["metric"] == "discount_drain_amount" and i.get("currency") == currency), None)
                if cur_item and cur_item.get("value") is not None:
                    cur_amt = Decimal(str(cur_item["value"]))
                    delta = cur_amt - prev_amt
                    pct = float((delta / prev_amt * Decimal("100")).quantize(Decimal("0.01"))) if prev_amt > 0 else None
                    changes.append({
                        "metric": "discount_drain_amount",
                        "currency": currency,
                        "current": money(cur_amt),
                        "previous": money(prev_amt),
                        "percent": pct,
                        "direction": "up" if delta > 0 else "down" if delta < 0 else "flat",
                        "current_evidence_id": cur_item["id"],
                        "previous_evidence_id": prev_item["id"],
                        "status": STATUS_AVAILABLE if cur_item.get("status") == STATUS_AVAILABLE and comp_status == STATUS_AVAILABLE else STATUS_PARTIAL,
                    })
            if comparison_items:
                comparison = {"period": comp_window, "items": comparison_items, "changes": changes}
            limitations.append("Comparison covers discount totals on recorded non-cancelled orders in the previous equal-length window.")

    if not items:
        overall = STATUS_UNAVAILABLE if (disc_err and txn_err) else STATUS_PARTIAL
        if not warnings:
            warnings.append("No discount or payment-transaction records found in this window.")
    elif any(i.get("status") == STATUS_AVAILABLE for i in items):
        overall = STATUS_AVAILABLE if all(i.get("status") == STATUS_AVAILABLE for i in items) else STATUS_PARTIAL
    else:
        overall = STATUS_PARTIAL

    return {
        "overall_status": overall,
        "items": items,
        "comparison_items": comparison_items,
        "comparison": comparison,
        "warnings": list(dict.fromkeys(warnings)),
        "limitations": list(dict.fromkeys(limitations)),
    }


def iso_now(now: datetime) -> str:
    return ensure_utc(now).isoformat().replace("+00:00", "Z")
