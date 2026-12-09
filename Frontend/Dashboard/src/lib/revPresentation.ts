import { formatCurrency } from "@/lib/currency";
import type {
  EvidenceItem, EvidencePeriod, InvestigationStep, RevAnswerConfidence,
  RevAnswerPayload, RevClaimConfidence, RevCoverageSummary,
  RevConfidenceCategory, RevResponseSection, SpecialistsSummary,
} from "./revStream";

export const textValue = (value: unknown): string => typeof value === "string" ? value : "";
export const stringList = (value: unknown): string[] => Array.isArray(value)
  ? value.filter((entry): entry is string => typeof entry === "string" && Boolean(entry.trim())) : [];
export const recordList = <T extends object>(value: unknown): T[] => Array.isArray(value)
  ? value.filter((entry): entry is T => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry)) : [];
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

/** Both gateway response formats are retained; no evidence is certified here. */
export function normaliseRevAnswer(value: unknown): RevAnswerPayload | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed); } catch { return undefined; }
  }
  const outer = record(parsed);
  if (!["text", "response_type", "response", "situation", "insight", "implication", "recommendation", "evidence", "facts", "comparison_facts", "investigation"].some(key => key in outer)) return undefined;
  const nested = record(outer.response);
  const response = { ...outer, ...nested } as Partial<NonNullable<RevAnswerPayload["response"]>>;
  return {
    ...nested, ...outer,
    response_type: textValue(outer.response_type) || "analysis",
    read_only: true,
    text: textValue(outer.text) || textValue(nested.text),
    response: {
      situation: textValue(nested.situation) || textValue(outer.situation),
      insight: textValue(nested.insight) || textValue(outer.insight),
      implication: textValue(nested.implication) || textValue(outer.implication),
      recommendation: textValue(nested.recommendation) || textValue(outer.recommendation),
      confidence: response.confidence,
      // Task 210: the backend's ordered sections are carried verbatim and
      // validated at render time (answerSections), never re-ordered here.
      sections: response.sections,
      warnings: stringList(nested.warnings),
    },
  };
}

// ── Task 210: adaptive answer structure & evidence-derived confidence ───────
// The frontend renders only what the backend derived from recorded evidence.
// Malformed or legacy-shaped values are hidden, never adapted into invented
// certainty (the same no-fabrication discipline as the evidence state).

const CONFIDENCE_CATEGORIES: readonly RevConfidenceCategory[] =
  ["high", "moderate", "limited", "insufficient"];
const COVERAGE_STATES = ["no_data", "partial", "complete", "unknown"] as const;
const PERCENTAGE = /\d+(\.\d+)?\s*%/;

/**
 * The backend's ordered composable sections, kept in the exact order given.
 * A section with an empty id/label/text is dropped (no section may render
 * empty); a duplicated id keeps its first occurrence only.
 */
export function answerSections(
  value?: RevAnswerPayload["response"] | null,
): RevResponseSection[] {
  const raw = record(value as unknown).sections;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const sections: RevResponseSection[] = [];
  for (const entry of raw) {
    const item = record(entry);
    const id = textValue(item.id);
    const label = textValue(item.label).trim();
    const text = textValue(item.text).trim();
    if (!id || !label || !text || seen.has(id)) continue;
    seen.add(id);
    sections.push({ id, label, text });
  }
  return sections;
}

function validCoverage(value: unknown): RevCoverageSummary | undefined {
  const cov = record(value);
  if (!COVERAGE_STATES.includes(cov.coverage as (typeof COVERAGE_STATES)[number])) return undefined;
  if (typeof cov.currency_comparable !== "boolean" || typeof cov.certified !== "boolean") return undefined;
  if (typeof cov.freshness !== "string" || !cov.freshness.trim()) return undefined;
  const window = record(cov.window);
  return {
    window: {
      label: textValue(window.label) || null,
      start: textValue(window.start) || null,
      end: textValue(window.end) || null,
      timezone: textValue(window.timezone) || null,
    },
    coverage: cov.coverage as RevCoverageSummary["coverage"],
    freshness: cov.freshness,
    currency_comparable: cov.currency_comparable,
    certified: cov.certified,
    limits: stringList(cov.limits),
  };
}

/**
 * The evidence-derived confidence contract. Returns `undefined` — the
 * renderer then shows nothing — for a legacy numeric `{ score, basis }`
 * shape, a malformed object, or a communication that carries a percentage
 * (a number in confidence is exactly what this contract forbids).
 */
export function answerConfidence(
  value?: RevAnswerPayload["response"] | null,
): RevAnswerConfidence | undefined {
  const confidence = record(value as unknown).confidence;
  const entry = record(confidence);
  if (!CONFIDENCE_CATEGORIES.includes(entry.category as RevConfidenceCategory)) return undefined;
  const communication = textValue(entry.communication).trim();
  if (!communication || PERCENTAGE.test(communication)) return undefined;
  const claims: Record<string, RevClaimConfidence> = {};
  for (const [claimId, rawClaim] of Object.entries(record(entry.claims))) {
    const claim = record(rawClaim);
    if (!CONFIDENCE_CATEGORIES.includes(claim.category as RevConfidenceCategory)) return undefined;
    claims[claimId] = {
      category: claim.category as RevConfidenceCategory,
      basis: stringList(claim.basis),
      limitations: stringList(claim.limitations),
    };
  }
  // A malformed coverage block hides only the "How I checked" disclosure;
  // the (separate) communication sentence still renders when it is clean.
  const coverage = validCoverage(entry.coverage);
  return {
    category: entry.category as RevConfidenceCategory,
    claims,
    coverage,
    communication,
  };
}

/**
 * Merchant copy for the coverage representation, kept separate from
 * confidence (spec 5.D: "coverage is not confidence"). Rendered in the
 * "How I checked" disclosure, never inline with the answer.
 */
export function coverageDisclosure(
  coverage: RevCoverageSummary,
): { summary: string; limits: string[] } {
  const state = coverage.coverage.replace("_", " ");
  const summary = [
    `Coverage: ${state}`,
    `Freshness: ${coverage.freshness}`,
    `Currencies comparable: ${coverage.currency_comparable ? "yes" : "no"}`,
    `Order coverage certified: ${coverage.certified ? "yes" : "no"}`,
  ].join(" · ");
  return { summary, limits: coverage.limits };
}

// Deduplicate only matching content, never infer that a summary covers a section.
export const comparableText = (value: string): string => value.toLowerCase().replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
export function coveredBy(body: string, value: string): boolean {
  const normalise = (text: string) => comparableText(text).replace(/\s+([.!?])/g, "$1").replace(/\.$/, "").trim();
  const candidate = normalise(value);
  if (!candidate) return false;
  const blocks = [body];
  const sentences = (text: string) => {
    const chunks = text.split(/([.!?])\s+/);
    return chunks.filter((_chunk, index) => index % 2 === 0).map((chunk, index) => chunk + (chunks[index * 2 + 1] || ""));
  };
  const paragraphs: string[] = [];
  let pending: string[] = [];
  const flush = () => { if (pending.length) paragraphs.push(pending.join(" ")); pending = []; };
  for (const original of body.split("\n")) {
    if (!original.trim()) { flush(); continue; }
    const heading = original.match(/^\s*#{1,6}\s+(.*)$/);
    if (heading) { flush(); paragraphs.push(heading[1]); continue; }
    const entry = original.match(/^\s*(?:[-*+]\s+|\d+[.)]\s+)(.*)$/);
    if (entry) { flush(); pending.push(entry[1]); }
    else pending.push(original.trim());
  }
  flush();
  for (const line of paragraphs) {
    blocks.push(line);
    // The backend's numbered recommendations use a bold label and an em dash.
    // Recognise those explicit fields, without treating arbitrary substrings
    // (including statements within a negation) as independent claims.
    const recommendation = line.match(/^\*\*([^*]+)\*\*\s*[—–]\s*(.*)$/);
    if (recommendation) blocks.push(recommendation[1], recommendation[2]);
    blocks.push(...sentences(line));
    if (recommendation) blocks.push(...sentences(recommendation[2]).map(sentence => sentence.replace(/^Measure:\s*/, "")));
  }
  return blocks.some(block => normalise(block) === candidate);
}

export function numericValue(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function formatEvidenceValue(item: EvidenceItem): string {
  if (!["available", "partial"].includes(item.status)) return "Unavailable";
  const numeric = numericValue(item.value);
  if (numeric === null) return "Unavailable";
  if (item.unit === "currency") {
    if (typeof item.currency !== "string" || !/^[A-Z]{3}$/.test(item.currency)) return "Unavailable (currency missing or invalid)";
    return formatCurrency(numeric, item.currency, { fractionDigits: 2 }) ?? "Unavailable (currency missing or invalid)";
  }
  if (item.unit === "ratio") return Number.isFinite(numeric * 100) ? `${Math.round(numeric * 100)}%` : "Unavailable";
  return item.unit === "count" && Number.isInteger(numeric) && numeric >= 0 ? String(numeric) : "Unavailable";
}

export type EvidenceState = "verified" | "partial" | "unverified" | "unavailable";
export function validationSucceeded(evidence?: RevAnswerPayload["evidence"]): boolean {
  return evidence?.validation?.valid === true && Array.isArray(evidence.validation.errors) && evidence.validation.errors.length === 0;
}
export function evidenceItemWellFormed(item: EvidenceItem): boolean {
  return [item.id, item.metric, item.label, item.source, item.definition, item.period?.start, item.period?.end]
    .every(value => typeof value === "string" && Boolean(value.trim()))
    && validTimestamp(item.period?.start) && validTimestamp(item.period?.end);
}
export function evidenceState(evidence?: RevAnswerPayload["evidence"]): EvidenceState {
  const collections = [evidence?.items, evidence?.comparison_items];
  const malformed = collections.some((collection, index) => {
    // comparison_items is optional; items is required by the evidence contract.
    if (index === 1 && collection === undefined) return false;
    return !Array.isArray(collection) || collection.some(entry => !entry || typeof entry !== "object" || Array.isArray(entry));
  });
  const items = [...recordList<EvidenceItem>(evidence?.items), ...recordList<EvidenceItem>(evidence?.comparison_items)];
  const usable = items.filter(item => !formatEvidenceValue(item).startsWith("Unavailable"));
  if (!usable.length) return "unavailable";
  if (malformed || !validationSucceeded(evidence) || items.some(item => !evidenceItemWellFormed(item))
    || new Set(items.map(item => item.id)).size !== items.length) return "unverified";
  return usable.length !== items.length || items.some(item => item.status !== "available") || evidence?.coverage?.complete === false ? "partial" : "verified";
}

function validTimestamp(value: unknown): boolean {
  const text = textValue(value);
  return /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(text)
    && Number.isFinite(Date.parse(text))
    && new Date(`${text.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) === text.slice(0, 10);
}
export function formatTimestamp(value: unknown): string {
  const text = textValue(value);
  if (!validTimestamp(text)) return "Not supplied or invalid";
  return text.replace("T", " ") + (text.includes("T") && !/(?:Z|[+-]\d{2}:\d{2})$/.test(text) ? " (timezone not supplied)" : "");
}

/** Human day-level date for a period bound; "" when the value must keep raw fidelity. */
function humanDate(value: unknown): string {
  const text = textValue(value);
  if (!validTimestamp(text)) return "";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(text);
  // Only re-format values with an explicit UTC basis (date-only or Z-suffixed).
  // Offset or naive timestamps keep formatTimestamp's raw fidelity contract:
  // never imply a conversion that was not made.
  if (!dateOnly && !/Z$/.test(text)) return "";
  const parsed = new Date(dateOnly ? `${text}T00:00:00Z` : text);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString("en-GB", {
    day: "2-digit", month: "short", year: "numeric", timeZone: "UTC",
  });
}

export function formatPeriod(period?: EvidencePeriod): string {
  // Interval semantics ("[start, end)") are engineering notation, never
  // merchant copy (spec §8): not rendered whatever the payload supplies.
  const timezone = textValue(period?.timezone);
  const start = humanDate(period?.start);
  const end = humanDate(period?.end);
  if (start && end) {
    return `${start} – ${end}${timezone ? ` (${timezone})` : " (timezone not supplied)"}`;
  }
  const bounds = `${formatTimestamp(period?.start)} – ${formatTimestamp(period?.end)}`;
  if (timezone) return `${bounds} (${timezone})`;
  return bounds.includes("timezone not supplied") ? bounds : `${bounds} (timezone not supplied)`;
}

/**
 * Adapt a legacy RevResponse object (persisted turns from before the
 * normalized payload contract) into the shared answer schema, so one renderer
 * presents every turn. Confidence is carried but never badged: the presentation
 * layer decides, and badge discipline (spec P5) hides uncalibrated scores.
 */
export function legacyResponseToPayload(value: unknown): RevAnswerPayload {
  const record = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const pick = (key: string) => textValue(record[key]);
  const response: Record<string, unknown> = {};
  for (const key of ["situation", "insight", "implication", "recommendation"] as const) {
    const text = pick(key);
    if (text) response[key] = text;
  }
  const confidence = record.confidence as { score?: unknown; basis?: unknown } | undefined;
  if (typeof confidence?.score === "number" && Number.isFinite(confidence.score)) {
    response.confidence = { score: confidence.score, basis: textValue(confidence.basis) };
  }
  const warnings = stringList(record.warnings);
  if (warnings.length) response.warnings = warnings;
  const storefrontReview = record.storefront_review && typeof record.storefront_review === "object" && !Array.isArray(record.storefront_review)
    ? record.storefront_review as RevAnswerPayload["storefront_review"]
    : undefined;
  return {
    read_only: true,
    response_type: pick("response_type") || "analysis",
    text: pick("text"),
    response: Object.keys(response).length
      ? response as NonNullable<RevAnswerPayload["response"]>
      : undefined,
    ...(storefrontReview ? { storefront_review: storefrontReview } : {}),
  };
}

// ── Phase 5E: shared answer-state + disclosure helpers ──────────────────────
// Moved verbatim from RevAnswerView so the workspace renderer
// (RevInvestigationView) and the copilot renderer derive identical states,
// pills and "How I checked" copy from the same functions.

export type AnswerState = "verified" | "partial" | "unverified" | "unavailable" | "streaming";

export const ANSWER_STATE_PILL: Record<AnswerState, { label: string; fg: string; bg: string }> = {
  verified: { label: "Evidence verified", fg: "#067647", bg: "#ECFDF3" },
  partial: { label: "Partial evidence", fg: "#B54708", bg: "#FFFAEB" },
  unverified: { label: "Evidence unverified", fg: "#B54708", bg: "#FFFAEB" },
  unavailable: { label: "Evidence unavailable", fg: "#475467", bg: "#F2F4F7" },
  streaming: { label: "Investigating", fg: "#1F06AC", bg: "rgba(31,6,172,0.08)" },
};

/** Dark-canvas pills: tinted, never a light chip on black. */
export const ANSWER_STATE_PILL_DARK: Record<AnswerState, { label: string; fg: string; bg: string }> = {
  verified: { label: "Evidence verified", fg: "#40C977", bg: "rgba(64,201,119,0.14)" },
  partial: { label: "Partial evidence", fg: "#FDB022", bg: "rgba(253,176,34,0.12)" },
  unverified: { label: "Evidence unverified", fg: "#FDB022", bg: "rgba(253,176,34,0.12)" },
  unavailable: { label: "Evidence unavailable", fg: "#AFAFAF", bg: "rgba(255,255,255,0.08)" },
  streaming: { label: "Investigating", fg: "#B4A8FF", bg: "rgba(180,168,255,0.12)" },
};

export function answerStatePill(state: AnswerState, dark = false) {
  return (dark ? ANSWER_STATE_PILL_DARK : ANSWER_STATE_PILL)[state];
}

export function deriveAnswerState(payload: RevAnswerPayload, streaming: boolean): AnswerState {
  if (streaming) return "streaming";
  const state = evidenceState(payload.evidence);
  const degraded = recordList<SpecialistsSummary>(payload.specialists).some(specialist => specialist.status !== "success")
    || ["partial", "insufficient_data", "failed"].includes(String(payload.investigation?.status))
    || recordList<InvestigationStep>(payload.investigation?.steps)
      .some(step => step.status !== "completed" && step.status !== "skipped");
  return state === "verified" && degraded ? "partial" : state;
}

/** Honest wording for a step status — never claims completion for a step that did not complete. */
const STEP_STATUS_WORD: Record<string, string> = {
  pending: "did not run", running: "was still running", completed: "completed", failed: "failed",
  skipped: "was not needed for this question",
};

export function stepStatusWord(status: unknown): string {
  if (typeof status === "string" && STEP_STATUS_WORD[status]) return STEP_STATUS_WORD[status];
  return textValue(status) || "unknown";
}

/** Primitive coverage entries only — objects are not flattened into invented prose. */
export function coverageText(coverage?: Record<string, unknown>): string {
  if (!coverage || typeof coverage !== "object") return "";
  return Object.entries(coverage)
    .filter(([, value]) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(" · ");
}

export function freshnessText(freshness?: EvidenceItem["freshness"]): string {
  if (!freshness || typeof freshness !== "object") return "";
  const parts = [textValue(freshness.state), textValue(freshness.as_of)].filter(Boolean);
  if (typeof freshness.age_minutes === "number" && Number.isFinite(freshness.age_minutes)) {
    parts.push(`${Math.round(freshness.age_minutes)} minutes old`);
  }
  return parts.join(" · ");
}
