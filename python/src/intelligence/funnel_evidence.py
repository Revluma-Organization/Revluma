"""Tenant-scoped ShopifyQL funnel & Web Pixel evidence for Rev Intelligence.

Reads ``funnel_daily_snapshots`` (synced from ShopifyQL human sessions),
``store_pixel_connections``, and ``events`` strictly within the authenticated
organization's active stores. Never fabricates zero traffic when snapshots
are missing, and separates ShopifyQL funnel totals from consented Web Pixel
event floors.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone as dt_timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from .evidence import (
    STATUS_AVAILABLE,
    STATUS_PARTIAL,
    STATUS_UNAVAILABLE,
    UNIT_COUNT,
    UNIT_RATIO,
    UNIT_RECORD,
    ensure_utc,
    evidence_item,
    iso,
    period,
    previous_period,
    utc_now,
)
from .query import safe_query
from .revenue_evidence import ACTIVE_STORE_STATUSES, _safe_zoneinfo

_STORE_FILTER = (
    "s.organization_id = :org_id AND s.status IN ("
    + ", ".join("'" + status + "'" for status in ACTIVE_STORE_STATUSES)
    + ")"
)

_FRESH_DAYS = 4


def _row(row: Any, key: str, default: Any = None) -> Any:
    try:
        return row[key]
    except (KeyError, IndexError, TypeError):
        return getattr(row, key, default)


def _ratio(num: int, den: int) -> float | None:
    if den <= 0:
        return None
    val = (Decimal(num) / Decimal(den)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    return float(val)


def _freshness_for(latest_day: Any, now: datetime) -> dict[str, Any]:
    if latest_day is None:
        return {
            "state": "never_synchronized",
            "as_of": None,
            "age_seconds": None,
            "policy": "shopifyql-funnel-4d",
            "note": "No ShopifyQL daily funnel snapshot has been recorded yet.",
        }
    if isinstance(latest_day, datetime):
        latest_dt = ensure_utc(latest_day)
    else:
        latest_dt = datetime.combine(latest_day, datetime.min.time(), tzinfo=dt_timezone.utc)
    age_seconds = max(0.0, (now - latest_dt).total_seconds())
    age_days = age_seconds / 86400.0
    state = "fresh" if age_days <= _FRESH_DAYS else ("aging" if age_days <= 7 else "stale")
    return {
        "state": state,
        "as_of": iso(latest_dt),
        "age_seconds": round(age_seconds, 1),
        "policy": "shopifyql-funnel-4d",
        "note": f"Latest ShopifyQL session snapshot is {int(age_days)} day(s) before now.",
    }


def _date_bounds(start: datetime, end: datetime, timezone_name: str) -> tuple[Any, Any]:
    tz = _safe_zoneinfo(timezone_name)
    start_local = ensure_utc(start).astimezone(tz).date()
    end_local_dt = ensure_utc(end).astimezone(tz)
    # Include end date if timestamp carries partial time inside that day.
    end_local = end_local_dt.date() + timedelta(days=1 if end_local_dt.timetuple()[3:6] != (0, 0, 0) else 0)
    if end_local <= start_local:
        end_local = start_local + timedelta(days=1)
    return start_local, end_local


def _load_snapshot_window(db: Any, org_id: str, start_date: Any, end_date: Any) -> tuple[dict | None, str | None]:
    total_rows, err = safe_query(db, f"""
        SELECT COALESCE(SUM(f.sessions), 0) AS sessions,
               COALESCE(SUM(f.visitors), 0) AS visitors,
               COALESCE(SUM(f.cart_sessions), 0) AS cart_sessions,
               COALESCE(SUM(f.checkout_sessions), 0) AS checkout_sessions,
               COALESCE(SUM(f.completed_sessions), 0) AS completed_sessions,
               SUM(f.bounces) AS bounces,
               COUNT(*) FILTER (WHERE f.bounces IS NOT NULL) AS bounce_days,
               COUNT(DISTINCT f.day) AS days_count,
               MAX(f.day) AS latest_day,
               SUM(COALESCE(f.avg_session_seconds, 0) * f.sessions) AS weighted_seconds,
               SUM(f.sessions) FILTER (WHERE f.avg_session_seconds IS NOT NULL) AS seconds_sessions
        FROM funnel_daily_snapshots f
        JOIN stores s ON s.id = f.store_id
        WHERE {_STORE_FILTER}
          AND f.dimension = 'total'
          AND f.day >= :start_day AND f.day < :end_day
    """, {"org_id": org_id, "start_day": start_date, "end_day": end_date})
    if err:
        return None, err

    row = total_rows[0] if total_rows else {}
    sessions = int(_row(row, "sessions") or 0)
    days_count = int(_row(row, "days_count") or 0)
    if days_count == 0 and sessions == 0:
        return {"empty": True}, None

    cart = int(_row(row, "cart_sessions") or 0)
    checkout = int(_row(row, "checkout_sessions") or 0)
    completed = int(_row(row, "completed_sessions") or 0)
    visitors = int(_row(row, "visitors") or 0) if _row(row, "visitors") is not None else None
    bounces = int(_row(row, "bounces")) if int(_row(row, "bounce_days") or 0) > 0 and _row(row, "bounces") is not None else None
    sec_sess = int(_row(row, "seconds_sessions") or 0)
    avg_sec = round(float(_row(row, "weighted_seconds") or 0) / sec_sess, 1) if sec_sess > 0 else None

    split_rows, _split_err = safe_query(db, f"""
        SELECT f.dimension, f.dimension_value,
               COALESCE(SUM(f.sessions), 0) AS sessions,
               COALESCE(SUM(f.cart_sessions), 0) AS cart_sessions,
               COALESCE(SUM(f.checkout_sessions), 0) AS checkout_sessions,
               COALESCE(SUM(f.completed_sessions), 0) AS completed_sessions,
               SUM(f.bounces) AS bounces
        FROM funnel_daily_snapshots f
        JOIN stores s ON s.id = f.store_id
        WHERE {_STORE_FILTER}
          AND f.dimension IN ('device', 'landing_page', 'referrer', 'browser', 'os', 'country')
          AND f.day >= :start_day AND f.day < :end_day
        GROUP BY f.dimension, f.dimension_value
        ORDER BY sessions DESC
        LIMIT 80
    """, {"org_id": org_id, "start_day": start_date, "end_day": end_date})

    by_dim: dict[str, list[dict[str, Any]]] = {}
    for sr in split_rows or []:
        dim = str(_row(sr, "dimension") or "")
        val = str(_row(sr, "dimension_value") or "").strip()
        s_cnt = int(_row(sr, "sessions") or 0)
        if not dim or not val or s_cnt <= 0:
            continue
        c_cnt = int(_row(sr, "cart_sessions") or 0)
        chk_cnt = int(_row(sr, "checkout_sessions") or 0)
        comp_cnt = int(_row(sr, "completed_sessions") or 0)
        entry = {
            "segment": val[:120],
            "sessions": s_cnt,
            "cart_sessions": c_cnt,
            "checkout_sessions": chk_cnt,
            "completed_sessions": comp_cnt,
            "add_to_cart_rate": _ratio(c_cnt, s_cnt),
            "checkout_start_rate": _ratio(chk_cnt, s_cnt),
            "checkout_completion_rate": _ratio(comp_cnt, chk_cnt),
            "session_conversion_rate": _ratio(comp_cnt, s_cnt),
        }
        by_dim.setdefault(dim, []).append(entry)

    return {
        "empty": False,
        "days_count": days_count,
        "latest_day": _row(row, "latest_day"),
        "sessions": sessions,
        "visitors": visitors,
        "cart_sessions": cart,
        "checkout_sessions": checkout,
        "completed_sessions": completed,
        "bounces": bounces,
        "avg_session_seconds": avg_sec,
        "add_to_cart_rate": _ratio(cart, sessions),
        "checkout_start_rate": _ratio(checkout, sessions),
        "checkout_completion_rate": _ratio(completed, checkout),
        "session_conversion_rate": _ratio(completed, sessions),
        "bounce_rate": _ratio(bounces, sessions) if bounces is not None else None,
        "by_dimension": by_dim,
    }, None


def retrieve_funnel_evidence(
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
    """Retrieve verified ShopifyQL funnel stages, device/landing-page splits, and Web Pixel telemetry."""
    now = ensure_utc(now or utc_now(), field="now")
    start = ensure_utc(start, field="start")
    end = ensure_utc(end, field="end")
    window = period(start, end, timezone_label=timezone or "UTC")
    start_day, end_day = _date_bounds(start, end, timezone or "UTC")

    warnings: list[str] = []
    limitations: list[str] = []
    items: list[dict[str, Any]] = []

    snap, snap_err = _load_snapshot_window(db, org_id, start_day, end_day)
    if snap_err:
        warnings.append("shopifyql_funnel_query_failed")
    freshness = _freshness_for(snap.get("latest_day") if snap and not snap.get("empty") else None, now)
    expected_days = max(1, (end_day - start_day).days)

    if snap and not snap.get("empty"):
        days_recorded = snap["days_count"]
        complete_days = days_recorded >= max(1, expected_days - 1) and freshness["state"] != "stale"
        cov = {
            "status": "complete" if complete_days else "partial",
            "period_status": "covered" if complete_days else "partial",
            "complete": complete_days,
            "source": "funnel_daily_snapshots",
            "note": f"{days_recorded} of {expected_days} day(s) of ShopifyQL session data recorded.",
        }
        if not complete_days:
            limitations.append(
                f"ShopifyQL funnel snapshots cover {days_recorded} of {expected_days} expected days in this period."
            )

        count_specs = [
            ("funnel_sessions", "Recorded human storefront sessions", snap["sessions"],
             "ShopifyQL daily human session count for the window."),
            ("funnel_cart_sessions", "Sessions adding to cart", snap["cart_sessions"],
             "ShopifyQL sessions recording at least one add-to-cart action."),
            ("funnel_checkout_sessions", "Sessions reaching checkout", snap["checkout_sessions"],
             "ShopifyQL sessions reaching checkout."),
            ("funnel_completed_sessions", "Sessions completing checkout", snap["completed_sessions"],
             "ShopifyQL sessions reaching order confirmation."),
        ]
        for metric, label, val, defn in count_specs:
            items.append(evidence_item(
                metric, label=label, value=val, unit=UNIT_COUNT, window=window,
                source="funnel_daily_snapshots", definition=defn, domain="marketing",
                coverage=cov, freshness=freshness,
                status=STATUS_AVAILABLE if complete_days else STATUS_PARTIAL,
            ))

        rate_specs = [
            ("funnel_add_to_cart_rate", "Session add-to-cart rate", snap["add_to_cart_rate"],
             "Share of ShopifyQL sessions that added at least one item to cart."),
            ("funnel_checkout_start_rate", "Session checkout-start rate", snap["checkout_start_rate"],
             "Share of ShopifyQL sessions that initiated checkout."),
            ("funnel_checkout_completion_rate", "Checkout completion rate", snap["checkout_completion_rate"],
             "Share of checkout-initiating sessions that completed purchase."),
            ("funnel_session_conversion_rate", "Storefront session conversion rate", snap["session_conversion_rate"],
             "Share of ShopifyQL sessions that completed purchase."),
        ]
        if snap["bounce_rate"] is not None:
            rate_specs.append((
                "funnel_bounce_rate", "Session bounce rate", snap["bounce_rate"],
                "Share of ShopifyQL sessions that bounced after one view.",
            ))
        for metric, label, val, defn in rate_specs:
            if val is None:
                continue
            items.append(evidence_item(
                metric, label=label, value=val, unit=UNIT_RATIO, window=window,
                source="funnel_daily_snapshots", definition=defn, domain="marketing",
                coverage=cov, freshness=freshness,
                status=STATUS_AVAILABLE if complete_days else STATUS_PARTIAL,
            ))

        if snap["avg_session_seconds"] is not None:
            items.append(evidence_item(
                "funnel_avg_session_seconds", label="Weighted average session duration (seconds)",
                value=snap["avg_session_seconds"], unit=UNIT_RATIO, window=window,
                source="funnel_daily_snapshots", domain="marketing",
                definition="Session-weighted average session duration across recorded days.",
                coverage=cov, freshness=freshness,
                status=STATUS_AVAILABLE if complete_days else STATUS_PARTIAL,
            ))

        devices = snap["by_dimension"].get("device") or []
        if devices:
            items.append(evidence_item(
                "funnel_device_breakdown", label="Funnel conversion split by device",
                value=devices[:5], unit=UNIT_RECORD, window=window,
                source="funnel_daily_snapshots", domain="marketing",
                definition="ShopifyQL funnel sessions, cart rates, and checkout completion rates grouped by device type.",
                coverage=cov, freshness=freshness,
                status=STATUS_AVAILABLE if complete_days else STATUS_PARTIAL,
            ))

        landing_pages = [
            lp for lp in (snap["by_dimension"].get("landing_page") or [])
            if lp["sessions"] >= 20
        ]
        if landing_pages:
            # Surface highest-traffic pages ranked by lowest session conversion so drop-off pages surface immediately.
            landing_pages.sort(key=lambda r: (
                r["session_conversion_rate"] if r["session_conversion_rate"] is not None else 1.0,
                -r["sessions"],
            ))
            items.append(evidence_item(
                "funnel_landing_page_bottlenecks", label="High-traffic landing pages with lowest conversion",
                value=landing_pages[:5], unit=UNIT_RECORD, window=window,
                source="funnel_daily_snapshots", domain="marketing",
                definition="Landing pages with at least 20 sessions ranked by lowest session conversion rate.",
                coverage=cov, freshness=freshness,
                status=STATUS_AVAILABLE if complete_days else STATUS_PARTIAL,
            ))

        referrers = snap["by_dimension"].get("referrer") or []
        if referrers:
            items.append(evidence_item(
                "funnel_referrer_breakdown", label="Funnel performance by traffic referrer",
                value=referrers[:5], unit=UNIT_RECORD, window=window,
                source="funnel_daily_snapshots", domain="marketing",
                definition="Top traffic referrer sources with cart and checkout completion rates.",
                coverage=cov, freshness=freshness,
                status=STATUS_AVAILABLE if complete_days else STATUS_PARTIAL,
            ))
    else:
        limitations.append("ShopifyQL daily funnel snapshots are unavailable or not yet synced for this period.")

    # Web Pixel connection & raw pixel funnel events (consented floor)
    px_rows, _px_err = safe_query(db, f"""
        SELECT p.store_id, p.status, p.last_event_at, p.enabled_at
        FROM store_pixel_connections p
        JOIN stores s ON s.id = p.store_id
        WHERE {_STORE_FILTER}
    """, {"org_id": org_id})
    if px_rows:
        states = [{"status": str(_row(r, "status") or "unknown"),
                   "last_event_at": iso(_row(r, "last_event_at")) if _row(r, "last_event_at") else None}
                  for r in px_rows]
        items.append(evidence_item(
            "pixel_connection_health", label="Revluma Web Pixel connection status",
            value=states, unit=UNIT_RECORD, window=window,
            source="store_pixel_connections", domain="marketing",
            definition="Installation and recent event heartbeat of the consented Revluma Web Pixel.",
            status=STATUS_AVAILABLE,
        ))

    ev_rows, _ev_err = safe_query(db, f"""
        SELECT e.event_type, COUNT(*) AS event_count
        FROM events e
        JOIN stores s ON s.id = e.store_id
        WHERE {_STORE_FILTER}
          AND e.created_at >= :start AND e.created_at < :end
        GROUP BY e.event_type
        ORDER BY event_count DESC
        LIMIT 12
    """, {"org_id": org_id, "start": start, "end": end})
    for row in ev_rows or []:
        ev_type = str(_row(row, "event_type") or "")
        cnt = _row(row, "event_count")
        if ev_type and isinstance(cnt, int) and cnt > 0:
            items.append(evidence_item(
                f"pixel_event_{ev_type[:32]}", label=f"Consented event floor: {ev_type}",
                value=cnt, unit=UNIT_COUNT, window=window, source="events",
                discriminator=ev_type, domain="marketing",
                definition="Observed storefront pixel events (consented sessions floor, not universal traffic).",
                status=STATUS_PARTIAL,
            ))

    # Optional previous-period comparison for funnel metrics
    comparison_items: list[dict[str, Any]] = []
    comparison: dict[str, Any] | None = None
    if compare and snap and not snap.get("empty"):
        if comparison_start is not None and comparison_end is not None:
            comp_start = ensure_utc(comparison_start, field="comparison_start")
            comp_end = ensure_utc(comparison_end, field="comparison_end")
        else:
            comp_start, comp_end = previous_period(start, end)
        comp_s_day, comp_e_day = _date_bounds(comp_start, comp_end, timezone or "UTC")
        prev_snap, prev_err = _load_snapshot_window(db, org_id, comp_s_day, comp_e_day)
        if not prev_err and prev_snap and not prev_snap.get("empty"):
            comp_window = period(comp_start, comp_end, label="previous period", timezone_label=timezone or "UTC")
            prev_cov = {
                "status": "complete" if prev_snap["days_count"] >= max(1, (comp_e_day - comp_s_day).days - 1) else "partial",
                "period_status": "covered" if prev_snap["days_count"] >= max(1, (comp_e_day - comp_s_day).days - 1) else "partial",
                "complete": prev_snap["days_count"] >= max(1, (comp_e_day - comp_s_day).days - 1),
                "source": "funnel_daily_snapshots",
                "note": f"Comparison window covering {prev_snap['days_count']} day(s).",
            }
            changes: list[dict[str, Any]] = []
            for metric, label, unit in (
                ("funnel_sessions", "Previous period sessions", UNIT_COUNT),
                ("funnel_add_to_cart_rate", "Previous period add-to-cart rate", UNIT_RATIO),
                ("funnel_checkout_start_rate", "Previous period checkout-start rate", UNIT_RATIO),
                ("funnel_checkout_completion_rate", "Previous period checkout completion rate", UNIT_RATIO),
                ("funnel_session_conversion_rate", "Previous period session conversion rate", UNIT_RATIO),
            ):
                key = metric.removeprefix("funnel_")
                cur_val = snap.get(key)
                prev_val = prev_snap.get(key)
                if cur_val is None or prev_val is None:
                    continue
                prev_item = evidence_item(
                    metric, label=label, value=prev_val, unit=unit, window=comp_window,
                    source="funnel_daily_snapshots", domain="marketing",
                    definition=f"Comparison baseline for {metric}.",
                    coverage=prev_cov, status=STATUS_AVAILABLE if prev_cov["complete"] else STATUS_PARTIAL,
                )
                comparison_items.append(prev_item)
                cur_item = next((i for i in items if i["metric"] == metric), None)
                delta = round(float(cur_val) - float(prev_val), 4)
                pct = round((float(cur_val) - float(prev_val)) / float(prev_val) * 100.0, 2) if float(prev_val) > 0 else None
                changes.append({
                    "metric": metric,
                    "current": cur_val,
                    "previous": prev_val,
                    "delta": delta,
                    "percent": pct,
                    "direction": "up" if delta > 0 else "down" if delta < 0 else "flat",
                    "current_evidence_id": cur_item["id"] if cur_item else None,
                    "previous_evidence_id": prev_item["id"],
                    "status": STATUS_AVAILABLE,
                })
            comparison = {"period": comp_window, "changes": changes, "overall_status": STATUS_AVAILABLE if changes else STATUS_PARTIAL}

    if not items:
        overall = STATUS_UNAVAILABLE if snap_err else STATUS_PARTIAL
        if not warnings and snap and snap.get("empty"):
            warnings.append("No ShopifyQL funnel snapshots or pixel events are recorded for this window.")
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
