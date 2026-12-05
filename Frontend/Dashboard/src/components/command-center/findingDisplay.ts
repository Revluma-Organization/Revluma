import { AlertTriangle, Eye, Gauge, Siren } from "lucide-react";
import type { CommandCenterAppState } from "./StateBadge";
import type { Finding, SignalCategoryId } from "./types";
import { palette } from "./tokens";
import { formatCurrency } from "@/lib/currency";

/**
 * Shared finding display helpers for the minimal priority card and its
 * full-details side drawer. Pure formatting/severity logic only, no JSX, so
 * both surfaces stay consistent without import cycles.
 */

export const SIGNAL_CATEGORY_LABELS: Record<SignalCategoryId, string> = {
  storefront_readiness: "Storefront readiness",
  traffic_acquisition: "Traffic & acquisition",
  sales_revenue: "Sales & revenue",
  conversion_purchasing: "Conversion & purchasing",
  product_inventory: "Product & inventory",
  customer_fulfillment: "Customer & fulfillment",
};

/** The store's own currency sign (₦, €, $ ...), never an assumed dollar. */
export const money = (value: number, currency: string) => formatCurrency(value, currency) ?? `${value} ${currency}`;

export const dateTime = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(value),
      )
    : "Not recorded";

export const relativeTime = (value: string | null) => {
  if (!value) return "Recently";
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return "Recently";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  const days = Math.floor(minutes / 1440);
  if (days === 1) return "Yesterday";
  return `${days}d ago`;
};

export type Observation = NonNullable<NonNullable<Finding["evidence"]>["observations"]>[number];

export function observationText(item: Observation): string {
  if (item.value === null || item.availability !== "available") return "Unavailable";
  if (item.unit === "money" && typeof item.value === "number" && item.currency) {
    return money(item.value, item.currency);
  }
  if (item.unit === "count" || item.unit === "status") {
    return `${item.value}`;
  }
  if (item.unit === "percent" && typeof item.value === "number") {
    return `${item.value}%`;
  }
  return `${item.value} ${item.unit}`;
}

/**
 * The visible priority queue: the backend-selected primary finding first
 * (unless it already appears in the findings list), then every other finding
 * in backend order. Shared by the priorities section and the KPI strip so the
 * "Open issues" count always matches the rendered queue.
 */
export function selectQueueFindings(
  data: { priority_finding: Finding | null; findings: Finding[] } | null | undefined,
): Finding[] {
  if (!data) return [];
  const primary = data.priority_finding ?? null;
  const secondary = data.findings.filter((item) => item.id !== primary?.id);
  return primary ? [primary, ...secondary] : secondary;
}

export function isVerifiedFinding(finding: Finding): boolean {
  return (
    finding.evidence?.classification === "verified_observation" &&
    ["high", "moderate"].includes(String(finding.confidence?.classification))
  );
}

export function findingEvidenceAppState(finding: Finding): CommandCenterAppState {
  if (finding.evidence_freshness.state === "stale") return "stale";
  if (finding.coverage.state === "partial" || finding.coverage.state === "incomplete") {
    return "partial";
  }
  if (finding.evidence_freshness.state === "fresh" && finding.coverage.complete) {
    return "current";
  }
  return "unavailable";
}

/**
 * Render a backend enum as words.
 *
 * Every caller here feeds this from a payload field, and payload fields are
 * not guaranteed to be present: `signal_category`, `confidence.classification`,
 * `reporting_period.kind` and `evidence.source` are all optional on the wire,
 * and a missing one previously reached `.replaceAll()` directly and threw
 *
 *   TypeError: Cannot read properties of undefined (reading 'replaceAll')
 *
 * which the top-level boundary turned into a blank page. Keeping the guard in
 * one place means a new caller cannot reintroduce it.
 */
function words(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value.replaceAll("_", " ") : fallback;
}

export function formatSourceLabel(source: unknown): string {
  return words(source, "store");
}

export function categoryLabelFor(finding: Finding): string {
  const mapped = finding.signal_category ? SIGNAL_CATEGORY_LABELS[finding.signal_category] : undefined;
  return mapped || formatSourceLabel(finding.evidence?.source);
}

export function confidenceTextFor(finding: Finding): string {
  return `${words(finding.confidence?.classification, "Unclassified")} confidence`;
}

export function confidenceLabelFor(finding: Finding): string {
  const text = words(finding.confidence?.classification, "unclassified");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Evidence window derived from the finding's real reporting period dates,
 * e.g. "7d window". Null when the period bounds are absent or invalid, in
 * which case the card omits the window chip instead of inventing one.
 */
export function evidenceWindowLabelFor(finding: Finding): string | null {
  const { current_start, current_end } = finding.reporting_period ?? {};
  if (!current_start || !current_end) return null;
  const start = new Date(current_start).getTime();
  const end = new Date(current_end).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  const days = Math.round((end - start) / 86_400_000);
  if (!Number.isFinite(days) || days <= 0) return null;
  return `${days}d window`;
}

export function periodLabelFor(finding: Finding): string {
  const kind = words(finding.reporting_period?.kind, "period");
  const timezone = finding.reporting_period?.timezone || "UTC";
  return `${kind} · ${timezone}`;
}

export function verificationLabelFor(finding: Finding, isPrimary: boolean): string {
  const verified = isVerifiedFinding(finding);
  if (isPrimary) return verified ? "Verified finding" : "Evidence-limited";
  return verified ? "Ongoing" : "Evidence-limited";
}

export interface SeverityMeta {
  label: string;
  longLabel: string;
  base: string;
  deep: string;
  softBg: string;
  border: string;
  glowRgba: string;
  frameFrom: string;
  impactBars: number;
  Icon: typeof Siren;
}

export function getSeverityMeta(severity: Finding["severity"]): SeverityMeta {
  if (severity === "critical") {
    return {
      label: "Critical",
      longLabel: "Critical priority",
      base: palette.severity.critical.base,
      deep: palette.severity.critical.deep,
      softBg: palette.severity.critical.softBg,
      border: palette.severity.critical.border,
      glowRgba: "rgba(229, 72, 77, 0.16)",
      frameFrom: "rgba(229, 72, 77, 0.55)",
      impactBars: 3,
      Icon: Siren,
    };
  }
  if (severity === "high") {
    return {
      label: "High",
      longLabel: "High priority",
      base: palette.severity.high.base,
      deep: palette.severity.high.deep,
      softBg: palette.severity.high.softBg,
      border: palette.severity.high.border,
      glowRgba: "rgba(240, 120, 50, 0.16)",
      frameFrom: "rgba(240, 120, 50, 0.55)",
      impactBars: 3,
      Icon: AlertTriangle,
    };
  }
  if (severity === "medium") {
    return {
      label: "Medium",
      longLabel: "Medium priority",
      base: palette.severity.medium.base,
      deep: palette.severity.medium.deep,
      softBg: palette.severity.medium.softBg,
      border: palette.severity.medium.border,
      glowRgba: "rgba(229, 161, 38, 0.18)",
      frameFrom: "rgba(229, 161, 38, 0.6)",
      impactBars: 2,
      Icon: Gauge,
    };
  }
  return {
    label: "Low",
    longLabel: "Low priority",
    base: palette.severity.low.base,
    deep: palette.severity.low.deep,
    softBg: palette.severity.low.softBg,
    border: palette.severity.low.border,
    glowRgba: "rgba(100, 117, 232, 0.16)",
    frameFrom: "rgba(100, 117, 232, 0.55)",
    impactBars: 1,
    Icon: Eye,
  };
}
