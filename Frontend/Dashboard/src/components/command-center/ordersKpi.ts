import type { BusinessIndicator } from "@/lib/businessHealth";
import type { CommandCenterData, EvidenceResource } from "./types";

/**
 * The one answer to "how many orders came in this window?" for the Command
 * Center. The KPI tile, the pulse panel headline and any legend read it here
 * so they can never disagree.
 *
 * Source order:
 *
 * 1. `business_health` order indicator. The backend counts it directly from
 *    synchronized orders over the selected reporting window, in the store's
 *    timezone, excluding test orders. It does not depend on the Python
 *    business snapshot, so it is present even before a snapshot exists.
 * 2. A legacy `orders_today` / `net_orders` metric, if a snapshot carries one.
 *
 * Every outcome is explicit:
 *
 * - `verified`: a real count under complete, current order coverage. Zero is
 *   shown as `0`, because a verified zero is a result, not missing data.
 * - `limited`: a real count, but coverage is partial or stale. The number is
 *   shown with that qualifier, never hidden.
 * - `unavailable`: no count. The baseline names why (no access, sync failed,
 *   not synced yet) so the merchant knows whether anything needs doing.
 */

export type OrdersKpiState = "verified" | "limited" | "unavailable";

export interface OrdersKpi {
  value: number | null;
  state: OrdersKpiState;
  /** One- or two-word baseline for the tile. */
  baseline: string;
  /** Full explanation for the tooltip / panel. */
  title: string;
  /** True when the absence or limitation is something to act on. */
  needsAttention: boolean;
}

const LIMITED_BASELINE: Record<string, string> = {
  partial: "partial data",
  stale: "stale data",
  unknown: "unverified",
  unavailable: "unverified",
  unsupported: "unverified",
};

function windowLabel(data: CommandCenterData, indicator: BusinessIndicator | null): string {
  const label = data.context?.reporting_period?.label;
  if (typeof label === "string" && label.trim()) return label.trim().toLowerCase();
  const raw = indicator?.reporting_period?.label ?? data.business_health?.reporting_period?.current?.label;
  const match = typeof raw === "string" ? /^last_(\d+)_days$/.exec(raw) : null;
  if (match) return `last ${match[1]} days`;
  return "this window";
}

function orderIndicator(data: CommandCenterData): BusinessIndicator | null {
  const health = data.business_health;
  if (!health) return null;
  const byCategory = health.by_category?.orders;
  if (byCategory && byCategory.category === "orders") return byCategory;
  return health.indicators?.find((indicator) => indicator.category === "orders") ?? null;
}

function ordersResource(data: CommandCenterData): EvidenceResource | null {
  const storeId = data.context?.store?.id ?? null;
  const resources = data.evidence?.resources ?? [];
  return (
    resources.find((item) => item.resource === "orders" && (!storeId || item.store_id === storeId)) ??
    resources.find((item) => item.resource === "orders") ??
    null
  );
}

const plural = (count: number) => `${count.toLocaleString()} order${count === 1 ? "" : "s"}`;

/** Why there is no count, phrased for a merchant. */
function unavailableReason(
  data: CommandCenterData,
  indicator: BusinessIndicator | null,
): Pick<OrdersKpi, "baseline" | "title" | "needsAttention"> {
  const resource = ordersResource(data);
  switch (resource?.availability) {
    case "unauthorized":
      return {
        baseline: "no access",
        title:
          "Revluma doesn't have permission to read orders from Shopify. Reconnect Shopify on the Integrations page and approve order access.",
        needsAttention: true,
      };
    case "retrieval_failed":
      return {
        baseline: "sync failed",
        title: `The latest order sync failed, so no order count is shown.${resource.reason ? ` ${resource.reason}` : ""} Check the Integrations page.`,
        needsAttention: true,
      };
    case "not_synchronized":
      return {
        baseline: "syncing",
        title: "Orders haven't finished their first sync yet. The count appears as soon as it completes.",
        needsAttention: false,
      };
    case "unsupported":
      return {
        baseline: "unsupported",
        title: "Order data isn't supported for this store's platform yet.",
        needsAttention: false,
      };
    default:
      break;
  }
  if (!data.context?.store) {
    return {
      baseline: "no store",
      title: "Connect a store to see orders.",
      needsAttention: false,
    };
  }
  return {
    baseline: "unavailable",
    title:
      indicator?.explanation ||
      "The order count couldn't be loaded for this window. Refresh the page; if it persists, check the Integrations page.",
    needsAttention: true,
  };
}

export function resolveOrdersKpi(data: CommandCenterData): OrdersKpi {
  const indicator = orderIndicator(data);
  const window = windowLabel(data, indicator);

  if (indicator && typeof indicator.value === "number" && Number.isFinite(indicator.value)) {
    const value = indicator.value;
    const timezone = indicator.timezone ? ` (${indicator.timezone})` : "";
    if (indicator.data_quality === "complete") {
      return {
        value,
        state: "verified",
        baseline: window,
        title:
          value === 0
            ? `No orders were placed in the ${window}${timezone}. Order sync is complete and current, so this is a verified zero, not missing data.`
            : `${plural(value)} placed in the ${window}${timezone}. Test orders are excluded.`,
        needsAttention: false,
      };
    }
    // A count from a source that never synced, or that Revluma can no longer
    // read, is not a number worth showing. Say why instead.
    const access = ordersResource(data)?.availability;
    if (
      indicator.data_quality === "unavailable" ||
      indicator.data_quality === "unsupported" ||
      access === "unauthorized"
    ) {
      return { value: null, state: "unavailable", ...unavailableReason(data, indicator) };
    }
    return {
      value,
      state: "limited",
      baseline: LIMITED_BASELINE[indicator.data_quality] ?? "unverified",
      title: `${plural(value)} recorded in the ${window}, but order coverage is ${indicator.data_quality}, so the true number may be higher. ${indicator.coverage?.reason ?? ""}`.trim(),
      needsAttention: true,
    };
  }

  const metric =
    data.metrics?.find((item) => item.id === "orders_today" || item.id === "net_orders") ?? null;
  if (metric && typeof metric.value === "number" && Number.isFinite(metric.value)) {
    if (metric.availability === "available") {
      return {
        value: metric.value,
        state: "verified",
        baseline: "today",
        title: `${plural(metric.value)} recorded today. ${metric.definition}`.trim(),
        needsAttention: false,
      };
    }
    if (metric.availability === "stale" || metric.availability === "partial") {
      return {
        value: metric.value,
        state: "limited",
        baseline: LIMITED_BASELINE[metric.availability],
        title: metric.availability_reason || `${plural(metric.value)} recorded; coverage is ${metric.availability}.`,
        needsAttention: true,
      };
    }
  }

  return { value: null, state: "unavailable", ...unavailableReason(data, indicator) };
}
