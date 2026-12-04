import type { CommandCenterData } from "./types";
import { selectQueueFindings } from "./findingDisplay";
import type { StoreHealth } from "@/lib/storeHealth";

/**
 * Status board — the layout-ideas skill's named layout #3.
 *
 * The screen's question, in the skill's words, is *"Is anything broken right
 * now, and since when?"* Revluma's Command Center is a monitoring surface: an
 * operator opens it to find out whether last night's sync, a leak signal or an
 * unauthorized integration needs them. The layout that answers that in one
 * glance is the status board, not the classic KPI strip (the strip's own
 * documented failure mode is "monitoring: problems hide in the lists").
 *
 * This module owns the *state resolution* only, so the answer is unit-testable
 * independently of the banner that renders it, and so exactly one place decides
 * what "broken" means.
 */

export type PulseTone = "healthy" | "attention" | "blocked" | "unknown";

export interface PulseStatus {
  tone: PulseTone;
  /** Three words maximum — the banner's label. */
  label: string;
  /** A count and a scope, never a sentence. */
  detail: string;
  /** Full explanation for screen readers only. */
  description: string;
  /** The finding that drives the state, when one does. */
  attentionFindingId: string | null;
  /** Findings ranked by severity then priority, for the banner's action. */
  rankedFindingIds: string[];
  /** 0–100 health score, or null when it cannot be computed honestly. */
  score: number | null;
}

const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1 } as const;

function rankFindings(data: CommandCenterData) {
  return selectQueueFindings(data)
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => {
      const bySeverity = (SEVERITY_RANK[b.finding.severity] ?? 0) - (SEVERITY_RANK[a.finding.severity] ?? 0);
      if (bySeverity !== 0) return bySeverity;
      // Equal severity: the one that has been open longest is the one that has
      // had the most chance to cost money, and it answers "since when?". The
      // contract carries no numeric priority score, so none is invented.
      const aTime = Date.parse(a.finding.detected_at);
      const bTime = Date.parse(b.finding.detected_at);
      if (!Number.isNaN(aTime) && !Number.isNaN(bTime) && aTime !== bTime) return aTime - bTime;
      // Otherwise fall back to the server's own order, which already ranks the
      // priority finding first. Array.prototype.sort is stable.
      return a.index - b.index;
    })
    .map((entry) => entry.finding);
}

/** Evidence resources that are recorded but not usable right now. */
function blockedResources(data: CommandCenterData) {
  const resources = data.evidence?.resources ?? [];
  return resources.filter((resource) =>
    ["unauthorized", "retrieval_failed", "not_synchronized", "unsupported"].includes(resource.availability),
  );
}

/**
 * Resolve the banner state. Precedence is deliberate: a broken data pipeline
 * outranks a business finding, because every number on the page becomes
 * untrustworthy, and the reader must know that before acting on any of them.
 */
export function resolvePulseStatus(
  data: CommandCenterData,
  health: StoreHealth | null,
): PulseStatus {
  const ranked = rankFindings(data);
  const rankedFindingIds = ranked.map((finding) => finding.id);
  const score = health?.score ?? null;

  const blocked = blockedResources(data);
  const worst = ranked[0] ?? null;
  const stale = Boolean(data.business_state?.stale || data.business_state?.presentation_status === "stale");

  // Stale data outranks everything: the page's own numbers describe the past,
  // and a reader who does not know that will act on them as if they were live.
  // Previously this lived in a strip inside the queue card; collapsing that
  // card's siblings into disclosures would have lost the signal, so the banner
  // — the element that owns "is anything wrong?" — now carries it.
  if (stale) {
    return {
      tone: "blocked",
      label: "Data stale",
      detail: "figures show the last successful update",
      attentionFindingId: worst?.id ?? null,
      rankedFindingIds,
      score,
      description:
        "The underlying store data is stale, so every figure on this page describes the last " +
        "successful synchronization rather than current performance.",
    };
  }

  /*
   * A partial picture is disclosed here because the banner owns "is anything
   * wrong?", and it is now the only place that answer lives: Today's Brief used
   * to carry an "Evidence partial" label, and the brief has been removed. Losing
   * the signal with the card would have left a partial snapshot looking complete
   * — the failure mode this whole product exists to avoid.
   *
   * It ranks below stale and blocked: those mean the data is unusable or old,
   * which is worse than knowing it is incomplete.
   */
  if (data.business_state?.presentation_status === "partial") {
    return {
      tone: "attention",
      label: "Partial picture",
      detail: "part of your store could not be read",
      attentionFindingId: worst?.id ?? null,
      rankedFindingIds,
      score,
      description:
        "This snapshot was generated while part of the store could not be read. The figures " +
        "that are shown are verified, but they do not yet describe the whole business.",
    };
  }

  if (blocked.length > 0) {
    const names = blocked.slice(0, 2).map((resource) => resource.label);
    const more = blocked.length - names.length;
    return {
      tone: "blocked",
      label: "Data blocked",
      // The detail names the actual consequence in merchant words. The brief
      // used to carry "part of your store could not be read"; with the brief
      // gone, a bare source count would leave the merchant to infer it.
      detail: `${blocked.length} source${blocked.length === 1 ? " can't" : "s can't"} be read`,
      attentionFindingId: worst?.id ?? null,
      rankedFindingIds,
      score,
      description:
        `${blocked.length} monitored source${blocked.length === 1 ? " is" : "s are"} recorded but not ` +
        `usable (${names.join(", ")}${more > 0 ? `, ${more} more` : ""}). Figures drawn from ` +
        "them are incomplete until the connection is restored.",
    };
  }

  if (worst && (worst.severity === "critical" || worst.severity === "high")) {
    const count = ranked.filter((finding) => finding.severity === "critical" || finding.severity === "high").length;
    return {
      tone: "attention",
      label: "Attention needed",
      detail: `${count} high-priority finding${count === 1 ? "" : "s"}`,
      attentionFindingId: worst.id,
      rankedFindingIds,
      score,
      description:
        `${count} open finding${count === 1 ? " is" : "s are"} rated high or critical. ` +
        `The most severe is "${worst.title}" (${worst.severity}).`,
    };
  }

  if (ranked.length > 0) {
    return {
      tone: "attention",
      label: "Under review",
      detail: `${ranked.length} finding${ranked.length === 1 ? "" : "s"} open`,
      attentionFindingId: worst?.id ?? null,
      rankedFindingIds,
      score,
      description: `${ranked.length} open finding${ranked.length === 1 ? "" : "s"} at medium or low severity.`,
    };
  }

  const evaluation = data.signal_evaluation ?? null;
  if (!evaluation) {
    return {
      tone: "unknown",
      label: "Not evaluated",
      detail: "no signal run recorded",
      attentionFindingId: null,
      rankedFindingIds,
      score,
      description:
        "No signal evaluation has been recorded for this store, so the absence of findings " +
        "does not mean the store is healthy.",
    };
  }

  if (evaluation.incomplete) {
    const missing = evaluation.summary.total_signals - evaluation.summary.evaluated_count;
    return {
      tone: "unknown",
      label: "Partial coverage",
      detail: `${missing} signal${missing === 1 ? "" : "s"} not evaluated`,
      attentionFindingId: null,
      rankedFindingIds,
      score,
      description:
        `${missing} of ${evaluation.summary.total_signals} signal categories were not evaluated ` +
        "in this window, so a clean result is not yet a complete one.",
    };
  }

  return {
    tone: "healthy",
    label: "No issues found",
    detail: `${evaluation.summary.evaluated_count}/${evaluation.summary.total_signals} signals checked`,
    attentionFindingId: null,
    rankedFindingIds,
    score,
    description:
      `All ${evaluation.summary.total_signals} signal categories were evaluated and no open ` +
      "finding was returned in this window.",
  };
}

/** "Last synchronized 3 Dec, 09:45" or the honest absence of a timestamp. */
export function syncedLabel(data: CommandCenterData): string {
  const raw = data.evidence?.last_successful_sync_at ?? null;
  if (!raw) return "Sync time not recorded";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "Sync time not recorded";
  const formatted = date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `Synced ${formatted}`;
}
