import type { CommandCenterData, Finding } from "@/components/command-center/types";
import { confidenceLabelFor } from "@/components/command-center/findingDisplay";
import { formatCount, formatMoney } from "@/lib/briefPresentation";
import { resolveOperationalBriefing } from "@/lib/operationalBriefing";
import { formatCurrency } from "@/lib/currency";

/**
 * The Operational Brief, as a document.
 *
 * The screen is laid out like a written brief — an executive summary, then
 * performance, then what changed, then the evidence behind it, then what to do,
 * then its own history. That reading order is the point of the rebuild, so it is
 * modelled here rather than assembled inside JSX: every section resolves to a
 * plain object that may be `null`, and a `null` means the section is **not
 * rendered at all** rather than rendered empty.
 *
 * The rule this file exists to enforce: nothing is invented. Every string is
 * either read from the payload, formatted from a payload value, or is a label
 * for a payload value. When the data cannot support a section, the section
 * disappears — it does not get demo copy.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Small shared shapes
// ─────────────────────────────────────────────────────────────────────────────

export type BriefTone = "neutral" | "positive" | "attention" | "negative" | "progress";

export interface BriefChip {
  label: string;
  tone: BriefTone;
}

/** The three summary cards under the executive summary. */
export interface BriefSignalCard {
  id: string;
  kicker: string;
  tone: BriefTone;
  title: string;
  detail: string;
  /** Present only on the recommended-priority card. */
  isPriority?: boolean;
  /**
   * How well evidenced this signal is.
   *
   * `score` is only ever the backend's `confidence.numerical_score`. When that
   * is absent we carry `null` rather than a stand-in figure, so the UI can show
   * the band as a band instead of putting a decimal point on a guess.
   */
  confidence?: {
    score: number | null;
    band: string;
  } | null;
}

export interface BriefMetricCard {
  id: string;
  label: string;
  /** Formatted headline value, e.g. "$42,180.00" or "2.41%". */
  value: string;
  /** Change chip, e.g. "-11.4%". Null when the payload has no comparison. */
  change: BriefChip | null;
  /** One line of scope or context that qualifies the number. */
  note: string | null;
  /** Full definition, used as the accessible title. */
  definition: string | null;
}

export interface BriefDevelopment {
  id: string;
  title: string;
  detail: string;
  /** "Today · 07:40" / "Dec 03 · 16:15" — composed from the recorded time. */
  when: string;
  exactTime: string | null;
  lifecycle: BriefChip;
  route: string | null;
}

export interface BriefFindingTab {
  key: string;
  /** "F-01", "F-02" … derived from position, never invented per finding. */
  code: string;
  tabLabel: string;
  categoryLabel: string;
  title: string;
  confidence: BriefChip;
  /** The count of the evidence unit this finding is quantified in. */
  quantum: string | null;
  verifiedEvidence: string[];
  possibleFactors: string[];
  unknowns: string[];
  steps: string[];
  route: string | null;
}

export interface BriefPriority {
  rank: number;
  title: string;
  severity: BriefChip;
  confidence: BriefChip;
  whyItMatters: string | null;
  nextStep: string | null;
  route: string | null;
  findingCode: string | null;
}

export interface BriefHistoryRow {
  id: string;
  title: string;
  firstSeen: string | null;
  trajectory: BriefChip;
  outcome: string;
  route: string | null;
}

export interface OperationalBriefModel {
  /** "Operational Brief" heading context: window + verified + sync. */
  window: {
    currentLabel: string | null;
    comparisonLabel: string | null;
    /** "94% Telemetry Verified" — only when it can be computed from evidence. */
    verifiedChip: BriefChip | null;
  };
  assessment: {
    label: string;
    tone: BriefTone;
    confidence: BriefChip | null;
    /**
     * How much of the evidence behind this brief is trustworthy — "Evidence
     * stale", "Evidence partial", "Evidence verified". Always rendered, never
     * only when it is bad news: a merchant has to be able to tell a verified
     * brief from a partial one, and that means saying so on the good days too.
     */
    dataQuality: BriefChip;
    /** True when the brief describes a past state rather than current trading. */
    isStale: boolean;
    headline: string;
    summary: string;
    coverageNote: string | null;
    primaryAction: { label: string; href: string; isAnchor: boolean } | null;
  };
  /** A. Executive summary's three cards. May be fewer than three, never padded. */
  signals: BriefSignalCard[];
  /** B. Performance Overview. Empty array → section not rendered. */
  metrics: BriefMetricCard[];
  performanceNote: string | null;
  sessionsNote: string | null;
  /** The transparency strip above the split. Null when nothing to disclose. */
  limitation: string | null;
  /** C. Critical Developments, chronological, newest first. */
  developments: BriefDevelopment[];
  developmentsEmpty: { headline: string; explanation: string } | null;
  /** D. Intelligence Findings. */
  findings: BriefFindingTab[];
  /** E. Recommended Priorities. */
  priorities: BriefPriority[];
  prioritiesEmpty: { headline: string; explanation: string } | null;
  /** F. Monitoring & History. */
  history: BriefHistoryRow[];
  /** Disclosures that must survive: coverage, limits, what a clean result means. */
  footerNotes: string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Formatting helpers — all read payload values
// ─────────────────────────────────────────────────────────────────────────────

const SEVERITY_TONE: Record<Finding["severity"], BriefTone> = {
  critical: "negative",
  high: "negative",
  medium: "attention",
  low: "neutral",
};

const SEVERITY_LABEL: Record<Finding["severity"], string> = {
  critical: "Critical",
  high: "High",
  medium: "Med",
  low: "Low",
};

const LIFECYCLE_TONE: Record<string, BriefTone> = {
  new: "progress",
  ongoing: "attention",
  resolved: "positive",
};

function moneyOrCount(value: number, unit: "money" | "count" | "percent", currency: string | null): string {
  if (unit === "money") return formatMoney(value, currency).exact;
  if (unit === "percent") return `${value.toFixed(2)}%`;
  return formatCount(value);
}

/**
 * A date and a time, composed the way the brief reads them: "Today · 07:40",
 * "Dec 03 · 16:15". Falls back to the raw label when the timezone cannot be
 * resolved, rather than silently shifting the merchant's day.
 */
export function formatBriefTime(
  iso: string | null | undefined,
  timezone: string | null | undefined,
  now: Date = new Date(),
): { label: string; exact: string } | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const opts: Intl.DateTimeFormatOptions = timezone ? { timeZone: timezone } : {};
  let dayLabel: string;
  let exact: string;
  try {
    const month = new Intl.DateTimeFormat("en-US", { ...opts, month: "short" }).format(date);
    const day = new Intl.DateTimeFormat("en-US", { ...opts, day: "2-digit" }).format(date);
    const time = new Intl.DateTimeFormat("en-US", {
      ...opts,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);

    // "Today" is only used when the merchant's own calendar day matches — the
    // clock is read in the store's timezone, not the browser's.
    const sameDay = (a: Date, b: Date) =>
      new Intl.DateTimeFormat("en-CA", opts).format(a) === new Intl.DateTimeFormat("en-CA", opts).format(b);

    const yesterday = new Date(now.getTime() - 86_400_000);
    dayLabel = sameDay(date, now) ? "Today" : sameDay(date, yesterday) ? "Yesterday" : `${month} ${day}`;
    exact = `${month} ${day} · ${time}`;
    if (timezone) exact = `${exact} ${timezone.replaceAll("_", " ")}`;
    // The visible label is deliberately terse: a column of times that each end
    // in "UTC" is noise, and the zone is stated once in the masthead window.
    // The full zone stays in `exact` for the row's title attribute.
    return { label: `${dayLabel} · ${time}`, exact };
  } catch {
    return { label: date.toISOString().slice(0, 16).replace("T", " · "), exact: date.toISOString() };
  }
}

/** A short day label for the history table: "Dec 01". */
export function formatShortDay(iso: string | null | undefined, timezone?: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-US", {
      ...(timezone ? { timeZone: timezone } : {}),
      month: "short",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(5, 10);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// The resolver
// ─────────────────────────────────────────────────────────────────────────────

/** How many metric cards the performance grid shows before it stops. */
const MAX_METRICS = 6;
/** How many priorities the ranked column shows. */
const MAX_PRIORITIES = 4;

export function resolveOperationalBrief(
  data: CommandCenterData,
  options: { now?: Date } = {},
): OperationalBriefModel {
  const now = options.now ?? new Date();
  const briefing = resolveOperationalBriefing(data, { failure: null });
  const { assessment, context, developments: devs } = briefing;
  const timezone = context.timezone || null;

  // ── Window ────────────────────────────────────────────────────────────────
  const window = {
    currentLabel: context.reportingPeriodLabel || null,
    comparisonLabel: context.comparisonPeriodLabel || null,
    verifiedChip: buildVerifiedChip(data),
  };

  // ── A. Executive summary ──────────────────────────────────────────────────
  // The three cards are the brief's own three claims: what hurts, what helps,
  // and what to do about it. Each is drawn from a different part of the
  // payload, and any of them can be absent.
  const signals: BriefSignalCard[] = [];

  const topPriority = data.priority_finding ?? data.findings[0] ?? null;
  const featured = briefing.featured.item;

  if (featured) {
    signals.push({
      id: "primary-friction",
      kicker: featured.verification_status === "verified" ? "Primary friction" : "Possible friction",
      tone: featured.verification_status === "verified" ? "negative" : "attention",
      title: featured.title,
      detail: featured.evidence_summary || featured.explanation,
    });
  }

  const improvement = data.findings.find(
    (f) => f.id !== topPriority?.id && (f.type.includes("returning") || f.type.includes("customer")),
  );
  if (improvement) {
    signals.push({
      id: "emerging-opportunity",
      kicker: "Emerging opportunity",
      tone: "positive",
      title: improvement.title,
      detail: improvement.description,
    });
  }

  if (topPriority) {
    signals.push({
      id: "recommended-priority",
      kicker: `Recommended priority #${1}`,
      tone: "progress",
      title: topPriority.recommendation.step ?? topPriority.title,
      detail: topPriority.recommendation.rationale ?? topPriority.description,
      isPriority: true,
      // Only ever the backend's own figure. See confidenceScore().
      confidence: {
        score: confidenceScore(topPriority),
        band: confidenceLabelFor(topPriority),
      },
    });
  }

  // ── B. Performance overview ───────────────────────────────────────────────
  const metrics: BriefMetricCard[] = [];
  for (const metric of data.metrics ?? []) {
    if (metrics.length >= MAX_METRICS) break;
    // A metric the backend cannot evidence is absent, never zero.
    if (metric.value === null) continue;
    if (metric.availability === "unauthorized" || metric.availability === "not_synchronized") continue;
    if (metric.value === 0 && metric.zero_semantics === "unverified_zero_withheld") continue;

    metrics.push({
      id: metric.id,
      label: metric.label,
      value: moneyOrCount(metric.value, metric.unit, metric.currency),
      change: null,
      note: metric.availability === "stale" ? "Describes the last synchronized state" : null,
      definition: metric.definition || null,
    });
  }

  // Merge in the comparison the indicators computed for the same metric, so the
  // change chip is a real backend number rather than one derived here.
  const indicators = data.business_health?.indicators ?? [];
  const byTitle = new Map(indicators.map((i) => [i.title.toLowerCase(), i]));
  for (const card of metrics) {
    const indicator = byTitle.get(card.label.toLowerCase());
    if (indicator && indicator.change_pct !== null) {
      const pct = indicator.change_pct;
      card.change = {
        label: `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`,
        tone: pct < 0 ? "negative" : pct > 0 ? "positive" : "neutral",
      };
      if (indicator.metric_definition && !card.definition) card.definition = indicator.metric_definition;
      if (indicator.explanation && !card.note) card.note = indicator.explanation;
    }
  }

  const sessions = indicators.find((i) => /session/i.test(i.title));
  const sessionsNote =
    sessions && sessions.value !== null ? `${formatCount(Number(sessions.value))} verified sessions` : null;

  // ── The one transparency strip ────────────────────────────────────────────
  // Stated once, above the split, because it qualifies every number below it.
  const limitation =
    context.merchantLimitations[0] ??
    data.briefing.limitations[0] ??
    data.evidence.limitations[0] ??
    null;

  // ── C. Critical developments ──────────────────────────────────────────────
  const developments: BriefDevelopment[] = devs.items.map((item) => {
    const when = formatBriefTime(item.occurredAt, timezone, now);
    return {
      id: item.id,
      title: item.title,
      detail: item.explanation,
      when: when?.label ?? "",
      exactTime: when?.exact ?? null,
      lifecycle: {
        label: item.lifecycleLabel,
        tone: LIFECYCLE_TONE[item.lifecycle] ?? "neutral",
      },
      route: item.route,
    };
  });

  // ── D. Intelligence findings ──────────────────────────────────────────────
  // One tab per finding that has any evidence to show. A finding with no
  // verified evidence is not offered as an investigative panel, because the
  // panel's whole purpose is to separate evidence from hypothesis.
  const findings: BriefFindingTab[] = [];
  const ranked = rankFindings(data);
  for (const finding of ranked) {
    if (findings.length >= 3) break;
    const observations = (finding.evidence?.observations ?? [])
      .filter((o) => o.availability === "available" || o.availability === "stale" || o.availability === "partial")
      .map((o) => `${o.label}${o.value === null ? "" : `: ${o.unit === "money" && o.currency ? formatCurrency(o.value, o.currency) ?? `${o.value} ${o.currency}` : o.value}`}`);
    if (observations.length === 0) continue;

    const code = `F-${String(findings.length + 1).padStart(2, "0")}`;
    findings.push({
      key: finding.id,
      code,
      tabLabel: `${code}: ${shortTabName(finding)}`,
      categoryLabel: categoryText(finding.category),
      title: finding.title,
      confidence: {
        label: `${confidenceLabelFor(finding)} confidence`,
        tone:
          finding.confidence?.classification === "high"
            ? "positive"
            : finding.confidence?.classification === "moderate"
              ? "progress"
              : "neutral",
      },
      quantum: evidenceQuantum(finding),
      verifiedEvidence: observations,
      // "Possible factors" is the finding's own hypothesis, kept visually
      // separate from evidence so the two can never be mistaken for each other.
      possibleFactors: (finding.confidence?.rationale ?? []).slice(0, 3),
      unknowns: finding.unknowns.slice(0, 3),
      steps: buildSteps(finding),
      route: finding.investigation.route,
    });
  }

  // ── E. Recommended priorities ─────────────────────────────────────────────
  const priorities: BriefPriority[] = [];
  for (const [index, finding] of ranked.slice(0, MAX_PRIORITIES).entries()) {
    priorities.push({
      rank: index + 1,
      title: finding.title,
      severity: {
        label: SEVERITY_LABEL[finding.severity],
        tone: SEVERITY_TONE[finding.severity],
      },
      confidence: {
        // A percentage belongs here only when the backend scored it. Without
        // one, the band is the whole truth, so it stands alone.
        label: (() => {
          const score = confidenceScore(finding);
          const band = confidenceLabelFor(finding);
          return score === null ? band : `${band} · ${Math.round(score)}%`;
        })(),
        tone: "neutral",
      },
      whyItMatters: finding.description || finding.priority.rationale[0] || null,
      nextStep: finding.recommendation.step,
      route: finding.next_step.route || finding.investigation.route,
      findingCode: findings.find((f) => f.key === finding.id)?.code ?? null,
    });
  }

  // ── F. Monitoring & history ───────────────────────────────────────────────
  // Every row here is something the system actually recorded. A row is skipped
  // rather than padded with a placeholder when a field is missing.
  const history: BriefHistoryRow[] = [];
  for (const item of data.activity ?? []) {
    if (history.length >= 6) break;
    if (item.kind !== "business") continue;
    const finding = data.findings.find((f) => f.id === item.finding_id) ?? null;
    history.push({
      id: item.id,
      title: finding?.title ?? item.label,
      firstSeen: formatShortDay(item.occurred_at, timezone),
      trajectory: trajectoryChip(finding),
      outcome: finding?.description ?? item.note,
      route: finding?.next_step.route ?? null,
    });
  }

  // ── Disclosures that must survive the rebuild ─────────────────────────────
  const footerNotes: string[] = [];
  if (assessment.noFindingsNote) footerNotes.push(assessment.noFindingsNote);
  for (const note of context.missingEvidenceNotes.slice(0, 2)) footerNotes.push(note);

  return {
    window,
    assessment: {
      label: assessment.label,
      tone: assessment.tone,
      confidence: null,
      dataQuality: {
        label: assessment.dataQualityLabel,
        tone: assessment.dataQualityTone,
      },
      isStale: assessment.dataQuality === "stale",
      headline: assessment.headline,
      summary: assessment.summary,
      coverageNote: null,
      primaryAction: assessment.primaryAction,
    },
    signals,
    metrics,
    performanceNote: metrics.length > 0 ? null : "No metric is verified for this window, so none is shown.",
    sessionsNote,
    limitation,
    developments,
    developmentsEmpty:
      developments.length === 0
        ? {
            headline: devs.emptyHeadline ?? "Nothing recorded in this window",
            explanation:
              devs.emptyExplanation ?? "No verified development occurred in the current reporting period.",
          }
        : null,
    findings,
    priorities,
    prioritiesEmpty:
      priorities.length === 0
        ? {
            headline:
              data.priority_selection?.no_defensible_priority
                ? "No priority is defensible on current evidence"
                : "No finding meets the evidence threshold",
            explanation:
              data.priority_selection?.reason ??
              "This does not mean the store has no problems. It means none is provable from the evidence collected so far.",
          }
        : null,
    history,
    footerNotes,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pieces
// ─────────────────────────────────────────────────────────────────────────────

/**
 * "94% Telemetry Verified" — computed from the resources the payload reports.
 * Returns null when no resource was reported at all, because a percentage of
 * nothing is not 100%.
 */
function buildVerifiedChip(data: CommandCenterData): BriefChip | null {
  const resources = data.evidence?.resources ?? [];
  if (resources.length === 0) return null;
  const verified = resources.filter((r) => r.availability === "available").length;
  const pct = Math.round((verified / resources.length) * 100);
  return {
    label: `${pct}% Telemetry Verified`,
    tone: pct === 100 ? "positive" : pct >= 80 ? "progress" : "attention",
  };
}

/** Findings ordered the way the brief ranks them: priority first, then severity. */
function rankFindings(data: CommandCenterData): Finding[] {
  const severities: Record<Finding["severity"], number> = { critical: 0, high: 1, medium: 2, low: 3 };
  const ordered = [...(data.findings ?? [])].sort(
    (a, b) => severities[a.severity] - severities[b.severity],
  );
  const top = data.priority_finding;
  if (!top) return ordered;
  return [top, ...ordered.filter((f) => f.id !== top.id)];
}

/**
 * `category` is optional on the wire. Reading it through `.replaceAll()`
 * directly threw "Cannot read properties of undefined (reading 'replaceAll')"
 * and blanked the page, so every read goes through here.
 */
function categoryText(category: unknown): string {
  return typeof category === "string" && category ? category.replaceAll("_", " ") : "finding";
}

/** A tab needs a name short enough to sit in a pill. */
function shortTabName(finding: Finding): string {
  const words = finding.title.replace(/[^\w\s]/g, "").split(/\s+/).filter(Boolean);
  return words.slice(0, 3).join(" ") || categoryText(finding.category);
}

/** The count the finding is quantified in, e.g. "135 VIP orders". */
function evidenceQuantum(finding: Finding): string | null {
  const count = (finding.evidence?.observations ?? []).find((o) => o.unit === "count");
  if (!count || count.value === null) return null;
  return `${formatCount(Number(count.value))} ${categoryText(finding.category)}`;
}

/**
 * The next investigation steps, from the recommendation the backend recorded.
 * Never generated: when the recommendation is unavailable, the tab shows none.
 */
function buildSteps(finding: Finding): string[] {
  const rec = finding.recommendation;
  if (!rec.available) return [];
  const steps: string[] = [];
  if (rec.step) steps.push(rec.step);
  if (rec.validation_method) steps.push(rec.validation_method);
  if (rec.expected_result) steps.push(rec.expected_result);
  return steps;
}

/**
 * The finding's confidence as a 0-100 number, or null.
 *
 * Returns null whenever the backend did not record a numerical score. An
 * earlier version of this function fell back to 90/75/60 per classification,
 * which put a precise-looking figure next to a percent sign that the payload
 * never contained. A gauge that reads "90%" when the evidence merely says
 * "high" is the exact failure the brief exists to avoid, so absence is now
 * preserved all the way to the UI.
 */
function confidenceScore(finding: Finding): number | null {
  const score = (finding.confidence as { numerical_score?: number | null }).numerical_score;
  if (typeof score !== "number" || !Number.isFinite(score)) return null;
  return Math.max(0, Math.min(100, score <= 1 ? score * 100 : score));
}

function trajectoryChip(finding: Finding | null): BriefChip {
  if (!finding) return { label: "Monitoring", tone: "neutral" };
  if (finding.lifecycle?.state === "resolved" || finding.lifecycle?.invalidated)
    return { label: "Resolved", tone: "positive" };
  if (finding.lifecycle?.current_validity === "recurring") return { label: "Recurring", tone: "progress" };
  return { label: "Unresolved", tone: "negative" };
}
