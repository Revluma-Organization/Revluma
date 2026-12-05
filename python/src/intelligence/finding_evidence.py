"""Authorized finding lifecycle and supporting-evidence retrieval (Task 202)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from .evidence import EVIDENCE_SCHEMA_VERSION, STATUS_PARTIAL, STATUS_UNAVAILABLE, availability_of, ensure_utc, evidence_item, iso, period, utc_now
from .finding_contract import bounded_contract
from .query import safe_query

_FINDING_SQL = """
SELECT f.id, f.store_id, f.type, f.severity, f.status, f.title, f.description,
 f.evidence, f.action, f.dedupe_key, f.detected_at, f.acknowledged_at,
 f.resolved_at, f.dismissed_at, f.updated_at
FROM intelligence_findings f JOIN stores s ON s.id = f.store_id
WHERE s.organization_id = CAST(:org_id AS uuid) AND f.organization_id = CAST(:org_id AS uuid)
 AND s.status IN ('active','connected','syncing')
"""
_ORDER_SQL = """
SELECT o.external_order_id, o.external_order_name, o.ordered_at, o.total,
 o.refunded_total, o.currency, o.recovery_status
FROM orders o JOIN intelligence_findings f ON f.store_id = o.store_id
JOIN stores s ON s.id = f.store_id
WHERE f.id = CAST(:finding_id AS uuid) AND f.organization_id = CAST(:org_id AS uuid)
 AND s.organization_id = CAST(:org_id AS uuid) AND s.status IN ('active','connected','syncing')
 AND o.ordered_at >= :previous_start AND o.ordered_at < :current_end
ORDER BY o.ordered_at, o.id LIMIT 201
"""

_REFUND_SQL = """
SELECT t.external_id, t.external_order_id, t.processed_at, t.amount, t.currency, t.status
FROM order_transactions t JOIN intelligence_findings f ON f.store_id = t.store_id
JOIN stores s ON s.id = f.store_id
WHERE f.id = CAST(:finding_id AS uuid) AND f.organization_id = CAST(:org_id AS uuid)
 AND s.organization_id = CAST(:org_id AS uuid) AND t.kind = 'refund'
 AND t.status IN ('success','succeeded') AND t.processed_at >= :previous_start AND t.processed_at < :current_end
ORDER BY t.processed_at, t.external_id LIMIT 201
"""

_SCALAR_KEYS = {
    "verified", "complete", "currency", "currentCount", "previousCount",
    "currentRevenue", "previousRevenue", "currentRefundTotal", "previousRefundTotal",
    "refund_coverage_complete", "refund_sync_run_id", "currentReturning", "previousReturning",
    "currentStart", "currentEnd", "previousStart", "previousEnd",
    "coverage_source", "coverage_run_id", "failed_webhook_registrations",
    "primaryDomainHost", "customDomainCount", "totalDomainsCount",
    "totalProductsCount", "inactiveProductsCount",
    "analyticsAccessVerified", "verifiedSessions", "currentOrdersCount", "trafficEvaluated",
    "openAbandonedCount", "openAbandonedValue", "completedAfterCheckoutCount", "windowDays",
    "zeroStockCount", "totalLevelsCount", "inStockCount",
    "methodology", "outOfStockVariantsCount", "trackedPhysicalVariantsCount", "affectedProductsCount",
    "allLevelsCount", "excludedUntrackedLevelsCount", "excludedNonShippingLevelsCount", "excludedInactiveLevelsCount",
    "zeroPriceProductsCount", "zeroPriceVariantsCount", "purchasableZeroPriceVariantsCount",
    "physicalPurchasableZeroPriceVariantsCount",
    "unfulfilledOrdersCount", "ageThresholdHours",
    "recordedEventsCount", "activeProductsCount", "lastOrderAt", "observed_at",
    # Funnel leak findings (Backend/src/services/funnelFindingContract.js).
    "source", "dimension", "dimensionValue", "segmentSessions", "segmentCompleted",
    "referenceSessions", "referenceCompleted", "relativeGapPct", "zScore", "weeksEvaluated", "weeksBelow", "recurring",
    "stage", "currentDenominator", "currentSuccesses", "baselineDenominator", "baselineSuccesses", "relativeDropPct",
    "baselineStart", "baselineEnd", "baselineDays", "coincidingChangesCount",
    "mobileSessions", "mobileBounces", "desktopSessions", "desktopBounces", "mobileBounceRatePct", "desktopBounceRatePct",
    "shippingShareThresholdPct", "highShippingCompleted", "highShippingAbandoned", "lowShippingCompleted", "lowShippingAbandoned",
    "checkoutsWithAlert", "checkoutsWithAlertCompleted", "checkoutsWithoutAlert", "checkoutsWithoutAlertCompleted",
    "ordersWithPaymentAttempt", "ordersWithFailedPayment", "failedPaymentAttempts",
    "checkoutsWithPaymentAlert", "checkoutsWithPaymentAlertCompleted",
    "outOfStockCheckoutsCount", "outOfStockCheckoutsValue",
    "searchesCount", "zeroResultSearchesCount", "zeroResultSharePct",
    "estimateLabel", "estimateMethod", "estimateFormula", "estimateWindowDays", "affectedCount", "affectedUnit",
    "comparisonRate", "affectedRate", "rateGapLow", "rateGap", "downstreamRate", "estimatedOrdersLow", "estimatedOrders",
    "averageOrderValue", "aovOrdersCount", "estimatedValueLow", "estimatedValue",
    # Finding contract v2 (revenue-leak program, Phase 2).
    "unfulfilledOrdersValue", "lookbackDays", "rateGapHigh", "estimatedOrdersHigh", "estimatedValueHigh",
    "checkoutsWithoutPaymentAlert", "checkoutsWithoutPaymentAlertCompleted",
    "visitorsWithResults", "visitorsWithResultsPurchased", "visitorsZeroResult", "visitorsZeroResultPurchased",
    # Detector wave A (Backend/src/services/leakDetectorContract.js EVIDENCE_KEYS).
    "conversionWindowDays", "abandonedCheckoutsCount", "knownCustomerCheckoutsCount", "convertedCheckoutsCount",
    "convertedSharePct", "unconvertedContactableValue",
    "paymentAttemptsCount", "failedAttemptsCount", "ordersWithAttemptCount", "ordersWithFailedAttemptCount", "failureSharePct",
    "topErrorCode", "topErrorCodeCount", "topGateway", "topGatewayFailures", "spikeDay", "spikeDayFailures", "spikeDayAttempts",
    "ordersCount", "discountedOrdersCount", "discountedSharePct", "discountTotal", "revenueTotal", "averageDiscountDepthPct",
    "topCode", "topCodeOrders", "automaticDiscountOrders", "singleUseCodesCount",
    "spikeCode", "spikeCodeUses", "spikeCodePriorWeeklyAverage", "spikeCodeDiscount", "priorWeeks",
    "policyType", "policyLength", "policyMentionsDigital", "activeVariantsWithShippingFlag", "digitalVariantsCount", "digitalSharePct",
    "missingPolicies", "missingPoliciesCount", "physicalVariantsCount",
    "landingDaysCovered", "unavailableHandlesCount", "unavailableSessions", "missingHandlesCount",
    "topHandle", "topHandleSessions", "topHandleStatus",
    "redirectsCount", "redirectsToUnavailableCount", "redirectLoopsCount", "redirectChainsCount",
    "contentLinksCheckedCount", "contentLinksToUnavailableCount", "brokenTargetsCount", "topBrokenTarget", "topBrokenTargetRedirects",
    "topBrokenTargetStatus",
    "promisedBusinessDays", "fulfilledOrdersCount", "lateOrdersCount", "lateSharePct",
    "medianFulfillmentBusinessDays", "slowestFulfillmentBusinessDays",
    "ordersAssessedCount", "highRiskOrdersCount", "highRiskFulfilledCount", "highRiskFulfilledValue",
    "productsFlaggedCount", "topProductName", "topProductRefundedUnits", "topProductSoldUnits", "topProductRefundRatePct",
    "flaggedRefundedUnits", "flaggedRefundAmount",
    "variantsWithSalesCount", "unitsSold", "salesValue", "topVariantName", "topVariantUnits",
    "themeChangedAt", "themeName", "beforeStart", "afterEnd", "afterDays", "beforeDays",
    "beforeSessions", "beforeCompleted", "afterSessions", "afterCompleted", "beforeRatePct", "afterRatePct",
    # Detector wave B (Backend/src/services/leakWaveBContract.js EVIDENCE_KEYS).
    "daysCovered", "sessionBasis", "significant", "reviewLinePct", "rateLowPct", "rateHighPct",
    "totalSessions", "nonBuyingSessions", "nonBuyingSharePct", "nonBuyingSegmentsCount", "nonBuyingSegments", "topSegment",
    "topSegmentSessions", "topSegmentBounceRatePct", "botSuspected", "qualifiedSessions", "currentSessions", "previousSessions",
    "currentDays", "previousDays", "currentDailySessions", "previousDailySessions", "dailyChangePct", "declineLowPct",
    "declineHighPct", "rawCurrentSessions", "rawPreviousSessions", "currentCartSessions", "previousCartSessions", "topDecliningSource",
    "topDecliningSourceCurrent", "topDecliningSourcePrevious", "topDecliningSourceSharePct", "segmentCartSessions", "segmentOrders", "restSessions",
    "restCartSessions", "segmentCartRatePct", "restCartRatePct", "rateGapLowPct", "rateGapHighPct", "mobileCartSessions",
    "mobileOrders", "desktopCartSessions", "desktopOrders", "mobileCartRatePct", "desktopCartRatePct", "cartSessions",
    "checkoutSessions", "cartToCheckoutRatePct", "previousRatePct", "previousDenominator", "previousSuccesses", "completedSessions",
    "conversionRatePct", "rawSessions", "contentSessions", "contentCartSessions", "contentOrders", "contentPathsCount",
    "contentSharePct", "articlesWithTrafficCount", "articlesWithoutProductLinkCount", "sessionsWithoutProductLink", "topArticlePath", "topArticleSessions",
    "topArticleLinksProduct", "thinDescriptionCount", "emptyDescriptionCount", "noMediaCount", "mediaKnown", "thinSharePct",
    "thinPageLandingSessions", "productLandingSessions", "topThinProduct", "topThinProductSessions", "minDescriptionChars", "variantsCheckedCount",
    "compareAtBelowPriceCount", "compareAtBelowPriceProductsCount", "priceOutliersCount", "topAnomalyProduct", "topAnomalyVariant", "topAnomalyPrice",
    "topAnomalyCompareAt", "topAnomalyKind", "outlierRatio", "maturedBuyersCount", "oneOrderBuyersCount", "oneAndDoneRatePct",
    "matureDays", "cohortStart", "cohortEnd", "repeatBuyersCount", "lapsingBuyersCount", "lapsingSharePct",
    "lapsingRecordedSpend", "medianGapDays", "longestLapseDays", "latestCohortStart", "latestCohortEnd", "latestCohortBuyers",
    "latestCohortRepeaters", "priorCohortStart", "priorCohortBuyers", "priorCohortRepeaters", "latestRepeatRatePct", "priorRepeatRatePct",
    "repeatWindowDays",
    # Phase 5 pixel checkout detectors (Backend/src/services/funnelFindingContract.js EVIDENCE_KEYS).
    "stepFrom", "stepTo", "currentReached", "currentContinued", "previousReached", "previousContinued", "currentRatePct",
    "productId", "productTitle", "productViewers", "productAdders", "restViewers", "restAdders", "productAddRatePct", "restAddRatePct",
    "productAdds", "productRemovals", "restAdds", "restRemovals", "productRemovalRatePct", "restRemovalRatePct", "flaggedProductsCount",
    "testDevice", "referenceDevice", "testCheckouts", "testCompleted", "referenceCheckouts", "referenceCompleted", "testRatePct",
    "referenceRatePct", "widestGapStep", "paymentMethodType", "testDeviceOrders", "testDeviceWithMethod", "referenceDeviceOrders",
    "referenceDeviceWithMethod", "testSharePct", "referenceSharePct",
    "discountRejectedCheckouts", "rejectedCodesCount", "topRejectedCode", "topRejectedCodeCheckouts", "topRejectedCodeCompleted",
    "topRejectedCodeStatus", "unknownCodeCheckouts",
    "errorCheckoutsCount", "recurringErrorsCount", "topAlertType", "topAlertMessage", "topAlertCheckouts", "topAlertCompleted",
    "trackingIssue", "enabledAt", "lastEventAt", "hoursSinceLastEvent", "coverageRatioPct", "pixelSessions", "shopifyqlSessions",
    "coverageDays", "marketingConsentSharePct",
}

# Funnel stage drops compare session rates, not orders: attaching the period's
# order rows as their evidence would misdescribe what was measured.
# Wave B session-rate comparisons with a previous window are not order records either.
# Phase 5: checkout step continuation against the previous window is a checkout rate, not orders.
_NO_ORDER_RECORD_TYPES = {"funnel_stage_rate_drop", "traffic_decline", "cart_to_checkout_drop", "store_conversion_low",
                          "checkout_step_dropoff"}

_POINT_OBSERVATION_TYPES = {
    "integration_failure",
    "storefront_domain_unconfigured",
    "products_unpublished_or_unavailable",
    "no_recorded_traffic",
    "traffic_without_orders",
    "abandoned_checkouts_open",
    "inventory_stockouts",
    "active_products_zero_price",
    "unfulfilled_orders_backlog",
    "no_storefront_events",
    # Funnel findings measured over a window without a comparison period.
    "funnel_segment_conversion_gap",
    "mobile_engagement_gap",
    "abandonment_shipping_cost_shock",
    "abandonment_checkout_errors",
    "abandonment_payment_failures",
    "abandonment_out_of_stock_items",
    "search_zero_results",
    # Detector wave A: windows and current-state reads without a comparison period.
    "abandoned_checkout_recovery_gap",
    "payment_decline_pattern",
    "discount_dependence",
    "discount_code_volume_spike",
    "policy_catalogue_mismatch",
    "store_policies_missing",
    "traffic_to_unavailable_products",
    "broken_internal_links",
    "late_fulfillment_against_promise",
    "high_risk_orders_fulfilled",
    "refunds_concentrated_by_product",
    "demand_weighted_stockouts",
    "theme_change_conversion_drop",
    # Detector wave B: windows, catalogue state and matured cohorts without a comparison period.
    "non_buying_traffic",
    "dead_end_traffic_source",
    "device_conversion_gap",
    "content_to_commerce_gap",
    "product_page_content_gap",
    "price_anomaly",
    "one_and_done_rate",
    "repeat_buyers_lapsing",
    "cohort_repeat_decline",
    # Phase 5 pixel detectors measured over one window (or a current state).
    "product_view_to_cart_gap",
    "cart_removal_concentration",
    "checkout_device_friction",
    "payment_method_device_gap",
    "discount_code_rejected",
    "checkout_error_recurring",
    "pixel_tracking_gap",
}


def _get(row, key, default=None):
    try:
        return row[key]
    except (KeyError, TypeError, IndexError):
        return getattr(row, key, default)


def _json(value, fallback):
    if isinstance(value, (dict, list)):
        return value
    if value is None:
        return fallback
    try:
        import json
        return json.loads(str(value))
    except (TypeError, ValueError):
        return fallback


def _date(value):
    if not value:
        return None
    try:
        parsed = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return ensure_utc(parsed)
    except (TypeError, ValueError):
        return None


def _bounded_evidence(raw) -> dict:
    source = _json(raw, {})
    if not isinstance(source, dict):
        return {}
    result = {}
    for key in _SCALAR_KEYS:
        value = source.get(key)
        if isinstance(value, bool) or (isinstance(value, (int, float)) and not isinstance(value, bool)) or (isinstance(value, str) and len(value) <= 160):
            result[key] = value
    return result


def _bounded_action(raw) -> dict:
    action = _json(raw, {})
    if not isinstance(action, dict):
        return {}
    return {key: str(value)[:500] for key, value in action.items()
            if key in {"type", "label", "description", "recommendation", "measure"} and isinstance(value, (str, int, float))}


def retrieve_finding_evidence(organization_id: str, db, *, now: datetime | None = None,
                              timezone_name: str = "UTC", finding_reference: str | None = None,
                              latest: bool = False, include_history: bool = False,
                              lifecycle_status: str | None = None) -> dict:
    if not organization_id:
        raise ValueError("authenticated organization required")
    if finding_reference and latest:
        raise ValueError("latest cannot be combined with a finding reference")
    now = ensure_utc(now or utc_now(), field="now")
    params = {"org_id": organization_id}
    sql = _FINDING_SQL
    if finding_reference:
        import re
        if not re.fullmatch(r"[0-9a-fA-F-]{36}", str(finding_reference)):
            raise ValueError("invalid finding reference")
        sql += " AND f.id = CAST(:finding_id AS uuid)"
        params["finding_id"] = finding_reference
    elif lifecycle_status:
        if lifecycle_status not in {"open", "acknowledged", "resolved", "dismissed", "cleared"}:
            raise ValueError("invalid finding lifecycle")
        sql += " AND f.status = :status"
        params["status"] = lifecycle_status
    elif not include_history:
        sql += " AND f.status IN ('open','acknowledged')"
    sql += " ORDER BY f.detected_at DESC, f.id DESC LIMIT 26"
    rows, error = safe_query(db, sql, params)
    if error:
        return {"schema_version": EVIDENCE_SCHEMA_VERSION, "items": [], "warnings": ["finding_query_failed"],
                "limitations": ["Finding evidence is unavailable."], "overall_status": STATUS_UNAVAILABLE,
                "generated_at": iso(now)}
    if latest:
        rows = rows[:1]
    truncated = len(rows) > 25
    rows = rows[:25]
    items = []
    warnings = ["finding_result_truncated"] if truncated else []
    for row in rows:
        raw_evidence = _json(_get(row, "evidence"), {})
        evidence = _bounded_evidence(raw_evidence)
        # Finding contract v2: money range + method, or an explicit non-money
        # type, certainty, confidence, recurrence, overlap group. Only a
        # contract that validates is exposed; otherwise None (never guessed).
        contract = bounded_contract(raw_evidence.get("contract_v2") if isinstance(raw_evidence, dict) else None,
                                    _get(row, "type"))
        action = _bounded_action(_get(row, "action"))
        detected = _date(_get(row, "detected_at"))
        updated = _date(_get(row, "updated_at")) or detected
        status = str(_get(row, "status") or "unknown")
        current_end = _date(evidence.get("currentEnd"))
        verified = evidence.get("verified") is True and evidence.get("complete") is True
        stale = bool(status in {"open", "acknowledged"} and current_end and (now - current_end).total_seconds() > 48 * 3600)
        historical = status in {"resolved", "dismissed"}
        validity = ("historical_" + status if historical else "stale_unreverified" if stale
                    else "current_evidence_verified" if verified else "evidence_unverified")
        coverage = {"complete": verified and not stale, "status": "complete" if verified and not stale else "partial",
                    "finding_lifecycle": status, "current_validity": validity}
        age = max(0, int((now - updated).total_seconds())) if updated else None
        freshness = {"state": "stale" if stale or age is None or age > 86400 else "fresh" if age <= 3600 else "aging",
                     "as_of": iso(updated), "age_seconds": age, "policy": "finding-reverification-48h"}
        finding_id = str(_get(row, "id"))
        order_records = []
        refund_records = []
        previous_start, current_end_value = _date(evidence.get("previousStart")), current_end
        valid_period = bool(previous_start and current_end_value and previous_start < current_end_value)
        if previous_start and current_end_value and not valid_period:
            warnings.append(f"finding_measurement_period_invalid:{finding_id}")
        if valid_period and _get(row, "type") not in _NO_ORDER_RECORD_TYPES:
            is_refund = _get(row, "type") == "refund_increase"
            record_rows, record_error = safe_query(db, _REFUND_SQL if is_refund else _ORDER_SQL, {
                "org_id": organization_id, "finding_id": finding_id,
                "previous_start": previous_start, "current_end": current_end_value,
            })
            if record_error:
                warnings.append(f"finding_{'refund' if is_refund else 'order'}_evidence_unavailable:{finding_id}")
            else:
                if len(record_rows) > 200:
                    warnings.append(f"finding_{'refund' if is_refund else 'order'}_evidence_truncated:{finding_id}")
                for record in record_rows[:200]:
                    if is_refund:
                        refund_records.append({
                            "external_refund_id": _get(record, "external_id"),
                            "external_order_id": _get(record, "external_order_id"),
                            "processed_at": iso(_get(record, "processed_at")),
                            "amount": str(_get(record, "amount")) if _get(record, "amount") is not None else None,
                            "currency": _get(record, "currency"), "status": _get(record, "status"),
                        })
                    else:
                        order_records.append({
                            "external_order_id": _get(record, "external_order_id"),
                            "order_name": _get(record, "external_order_name"),
                            "ordered_at": iso(_get(record, "ordered_at")),
                            "total": str(_get(record, "total")) if _get(record, "total") is not None else None,
                            "refunded_total": str(_get(record, "refunded_total")) if _get(record, "refunded_total") is not None else None,
                            "currency": _get(record, "currency"), "lifecycle": _get(record, "recovery_status"),
                        })
        elif _get(row, "type") not in _POINT_OBSERVATION_TYPES:
            warnings.append(f"finding_measurement_period_unavailable:{finding_id}")
        # An invalid recorded period must degrade, not crash: the fallback
        # is a minimal one-second window ending at the detection time (or
        # now) — never a zero-length period, which period() refuses.
        fallback_end = detected or now
        window = period(previous_start if valid_period else fallback_end - timedelta(seconds=1),
                        current_end_value if valid_period else fallback_end,
                        timezone_label=timezone_name)
        value = {
            "finding_id": finding_id, "store_id": str(_get(row, "store_id")),
            "type": _get(row, "type"), "title": _get(row, "title"),
            # The producer's recorded dedupe signal: findings sharing one
            # store-scoped dedupe key are the same issue re-detected, not two
            # issues. Absent key means "no dedupe signal", never "duplicate".
            "dedupe_key": _get(row, "dedupe_key"),
            "description": _get(row, "description"), "severity": _get(row, "severity"),
            "lifecycle_status": status, "current_validity": validity,
            "detected_at": iso(detected), "updated_at": iso(updated),
            "acknowledged_at": iso(_get(row, "acknowledged_at")),
            "resolved_at": iso(_get(row, "resolved_at")), "dismissed_at": iso(_get(row, "dismissed_at")),
            "supporting_evidence": evidence, "finding_contract": contract, "recommendation_context": action,
            "underlying_order_records": order_records,
            "underlying_refund_records": refund_records,
            "evidence_relationship": "organization/store-scoped finding plus bounded order records inside its source measurement windows",
        }
        items.append(evidence_item("finding_evidence", label=_get(row, "title") or f"Finding {finding_id}",
            value=value, unit="record", window=window, source="intelligence_findings",
            status=STATUS_PARTIAL if historical or stale or not verified else "available",
            definition="Authorized finding lifecycle, certified source evidence and bounded underlying order records; historical or stale findings are not current operational problems.",
            coverage=coverage, freshness=freshness,
            limitations=["Existence of a finding row does not prove current validity.", "Underlying order retrieval is capped at 200 records; truncation is disclosed."],
            domain="findings", discriminator=finding_id,
            # The authorized row/lifecycle is itself a verified record even
            # when its source business evidence is partial or stale. Preserving
            # that record lets Task 211 invalidate old advice; it never promotes
            # the underlying finding to a current verified problem.
            classification="verified_fact",
            source_references=([{"source_id": str(evidence["coverage_run_id"]), "resource": str(evidence.get("coverage_source") or "order_coverage"), "sync_run_id": str(evidence["coverage_run_id"])}] if evidence.get("coverage_run_id") else []),
            provenance={"retrieval": "direct", "transformation": "Tenant/store join, source evidence allowlist, lifecycle evaluation and measurement-window order lookup.",
                        "calculation_version": "finding-evidence-v1", "lineage": [f"finding:{finding_id}"], "reproducible": True}))
    return {"schema_version": EVIDENCE_SCHEMA_VERSION, "items": items, "warnings": list(dict.fromkeys(warnings)),
            "limitations": ["A resolved/dismissed finding is historical; stale findings require re-verification."],
            "overall_status": availability_of(items) if items else STATUS_PARTIAL,
            "generated_at": iso(now)}
