// Rev Intelligence — server-sent event streaming client.
//
// The browser talks only to the Revluma Node gateway. This module owns SSE
// framing, cancellation and typed events so the workspace never renders an
// unvalidated provider payload directly.

import { getApiBaseUrl, getStreamingAuthHeaders, handleUnauthorized } from "@/lib/api";
import { announceSubscriptionBlock } from "@/hooks/useSubscriptionState";

export type EvidenceStatus = "available" | "partial" | "unavailable" | "unsupported";

export interface EvidencePeriod {
  start: string;
  end: string;
  timezone?: string;
  semantics?: string;
  label?: string;
}

export interface EvidenceItem {
  id: string;
  metric: string;
  label: string;
  value: string | number | null;
  unit: "currency" | "count" | "ratio";
  currency: string | null;
  status: EvidenceStatus;
  period: EvidencePeriod;
  source: string;
  definition: string;
  coverage?: Record<string, unknown>;
  freshness?: { state?: string; as_of?: string | null; age_minutes?: number };
  limitations?: string[];
}

export interface InvestigationStep {
  id: string;
  tool: string;
  label: string;
  /** ``skipped``: Rev's agent judged this planned source unnecessary; no evidence from it is claimed. */
  status: "pending" | "running" | "completed" | "failed" | "skipped";
  detail?: string | null;
}

export interface SpecialistsSummary {
  name: string;
  status: "success" | "partial" | "no_data" | "error";
  confidence?: number;
  fact_count?: number;
  signal_count?: number;
  warnings?: string[];
}

export interface RevFact {
  text: string;
  evidence_ids: string[];
  metric?: string;
  currency?: string | null;
  value?: unknown;
  unit?: string;
  status?: string;
}

export interface RevRecommendation {
  label: string;
  why: string;
  measure: string;
  executed: false;
  requires?: string;
  read_only?: boolean;
  evidence_ids?: string[];
}

export interface RevHypothesis {
  statement: string;
  status: "hypothesis";
  verified: false;
  confidence: number;
  basis_evidence_ids?: string[];
  note?: string;
}

export interface RevInvestigationMeta {
  id: string;
  question: string;
  intent: string;
  label?: string;
  status: string;
  period: EvidencePeriod & { compared_to?: { start: string; end: string; label?: string } };
  segment?: string | null;
  steps: InvestigationStep[];
  follow_ups: string[];
  tools_used?: string[];
  context_used?: Record<string, unknown>;
}

// Task 210 — evidence-derived confidence contract. Categories only: the
// backend derives every value from the payload's own recorded evidence
// (documented method D1); the frontend renders it, never recomputes or
// invents it. A numeric `score` does not exist in this contract.
export type RevConfidenceCategory = "high" | "moderate" | "limited" | "insufficient";

export interface RevClaimConfidence {
  category: RevConfidenceCategory;
  basis: string[];
  limitations: string[];
}

export interface RevCoverageSummary {
  window: {
    label: string | null;
    start: string | null;
    end: string | null;
    timezone: string | null;
  };
  coverage: "no_data" | "partial" | "complete" | "unknown";
  freshness: string;
  currency_comparable: boolean;
  certified: boolean;
  limits: string[];
}

export interface RevAnswerConfidence {
  category: RevConfidenceCategory;
  claims: Record<string, RevClaimConfidence>;
  /**
   * The separate coverage representation ("How I checked" disclosure).
   * Optional so a malformed coverage block hides only the disclosure while
   * a clean communication sentence still renders.
   */
  coverage?: RevCoverageSummary;
  /** One natural-language sentence; no percentages, no filler. */
  communication: string;
}

export interface RevResponseSection {
  id: string;
  label: string;
  text: string;
}

export interface RevResponseProfile {
  contract_version: string;
  response_intent: string;
  complexity: "simple" | "moderate" | "complex";
  explanation_depth: "concise" | "standard" | "detailed";
  recommendation_appropriate: boolean;
  clarification_required: boolean;
  confidence_communication: "implicit" | "inline" | "explicit";
  reason: string;
}

// Phase 5E: the server-built selected-finding reference echoed on persisted
// turns (Python `build_selected_finding`, contract `rev-selected-finding-v1`).
// Every field is server-resolved under the authenticated organization — the
// client renders it as context, never as verified evidence, and never trusts
// client-supplied finding evidence over this echo.
export interface SelectedFindingContext {
  contract_version?: string;
  finding_id: string;
  finding_version?: string | null;
  tenant?: { organization_id?: string; store_ids?: string[] };
  investigation_id?: string;
  title?: string;
  type?: string;
  lifecycle_state?: string;
  current_validity?: string;
  observation?: {
    title?: string;
    description?: string;
    severity?: string;
    dedupe_key?: string;
  } | null;
  metrics?: Record<string, unknown>;
  period?: unknown;
  currency?: string | null;
  evidence_references?: string[];
  evidence_quality?: string;
  confidence?: string;
  recommendation_history?: unknown[];
  investigation_history?: unknown[];
  limitations?: string[];
  missing_information?: string[];
  resource_references?: Array<{ resource?: string; source_id?: string; order_name?: string }>;
  coverage?: { status?: string; complete?: boolean };
  freshness?: { state?: string; as_of?: string | null };
  selection_source?: string;
  selected_at?: string | null;
  invalidation?: { invalidated?: boolean; reason?: string | null };
}

export interface RevAnswerPayload {
  contract_version?: string;
  correlation_id?: string;
  execution_id?: string;
  execution_metadata?: Record<string, unknown>;
  success?: boolean;
  read_only: boolean;
  response_type: string;
  text: string;
  // Presentation mode assigned by the backend's deterministic selector
  // (REV-CONVERSATION-EXPERIENCE-SPEC v1.0.0 §2). Optional: legacy persisted
  // turns predate the field and are adapted by the renderer's fallback.
  response_mode?: string;
  mode_reason?: string;
  /**
   * Understanding/gate metadata from the routing layer (conversational
   * intelligence upgrade §16). The frontend uses `gate` to keep conversational
   * turns out of report presentation even when legacy fields are present; it
   * never infers an investigation from incidental metadata.
   */
  understanding?: {
    intent?: string;
    gate?: string;
    source?: string;
    confidence?: number;
  } | null;
  response?: {
    situation?: string;
    insight?: string;
    implication?: string;
    recommendation?: string;
    /**
     * Task 210 union: new investigation responses carry the evidence-derived
     * confidence contract; persisted legacy turns carry a numeric
     * `{ score, basis }` that the renderer hides (badge discipline). The
     * normaliser distinguishes the two and renders only the former.
     */
    confidence?: { score: number; basis: string } | RevAnswerConfidence;
    /**
     * Task 210: the backend's ordered, non-empty composable sections. When
     * present they are authoritative — the renderer shows them in this
     * order (still skipping anything the text answer already carries) and
     * does not re-derive the legacy four keys.
     */
    sections?: RevResponseSection[];
    actions?: Array<{ label: string; tool?: string | null; params?: Record<string, unknown> }>;
    warnings?: string[];
  } | null;
  /** Task 210: the deterministic A–H response profile (renderer metadata only). */
  response_profile?: RevResponseProfile;
  investigation?: RevInvestigationMeta;
  evidence?: {
    schema_version?: string;
    generated_at?: string;
    items: EvidenceItem[];
    /** Previous-period items cited by comparison facts. */
    comparison_items?: EvidenceItem[];
    by_currency?: Record<string, { value: string | null; items: string[] }>;
    coverage?: Record<string, unknown>;
    freshness?: { state?: string; as_of?: string | null };
    limitations?: string[];
    validation?: { valid: boolean; errors: string[] };
  };
  facts?: RevFact[];
  comparison_facts?: RevFact[];
  hypotheses?: RevHypothesis[];
  unknowns?: string[];
  recommendations?: RevRecommendation[];
  selected_finding?: SelectedFindingContext | null;
  consistency?: {
    contract_version: "rev-consistency-v1";
    status: "new_context" | "context_changed" | "unchanged" | "evidence_changed";
    changed_fields: string[];
  } | null;
  reliability?: {
    contract_version: "rev-reliability-v1";
    failures: Array<{ category: string; stage: string; retryable: boolean }>;
    fallback_used?: boolean;
    partial_results_preserved?: boolean;
  } | null;
  specialists?: SpecialistsSummary[];
  warnings?: string[];
  storefront_review?: RevStorefrontReview | null;
  conversation_id?: string;
  message_id?: string | null;
}

export interface StorefrontPillarScores {
  checkout_cart: number;
  speed_scripts: number;
  links_traffic: number;
  catalog_margin: number;
  trust_ai: number;
}

export interface StorefrontCheckItem {
  id: string;
  pillar: keyof StorefrontPillarScores | string;
  category: string;
  status: "critical" | "warning" | "pass" | "skipped" | string;
  title: string;
  detail?: string | null;
  evidence_items?: string[];
  proof_receipt?: string | Record<string, unknown> | null;
  fix_hint?: string | null;
}

export interface StorefrontRemediationItem {
  rank?: number | null;
  check_id?: string | null;
  priority?: "high" | "medium" | string | null;
  pillar?: string | null;
  title?: string | null;
  surface?: string | null;
  fix?: string | null;
  artifact_key?: string | null;
}

export interface StorefrontRemediationPlan {
  summary?: string | null;
  items?: StorefrontRemediationItem[];
  artifacts?: Record<string, string>;
}

export interface StorefrontScoreDelta {
  previous_scan_id?: string | null;
  previous_score?: number | null;
  score_delta?: number | null;
  previous_scanned_at?: string | null;
  resolved_checks?: string[];
  new_issues?: string[];
}

export interface StorefrontCorrelatedTelemetry {
  period_label?: string | null;
  sessions?: number | null;
  add_to_cart_rate?: number | null;
  checkout_completion_rate?: number | null;
  session_conversion_rate?: number | null;
  devices?: Array<{
    device?: string | null;
    sessions?: number | null;
    add_to_cart_rate?: number | null;
    conversion_rate?: number | null;
  }>;
  open_findings?: Array<{ title?: string | null; severity?: string | null }>;
}

export interface StorefrontScanV2 {
  version: number;
  scan_id: string | null;
  share_url?: string | null;
  og_image_url?: string | null;
  scanned_at?: string | null;
  is_sample?: boolean;
  persisted?: boolean;
  store?: {
    domain?: string;
    origin?: string;
    title?: string | null;
    is_shopify?: boolean | null;
    currency?: string | null;
    country?: string | null;
    ttfb_ms?: number | null;
  } | null;
  score: number;
  score_band: "healthy" | "needs_attention" | "at_risk" | string;
  pillars: StorefrontPillarScores;
  summary: {
    critical: number;
    warning: number;
    pass: number;
    skipped: number;
    total_checks: number;
  };
  diagnostics?: {
    cart_probe?: {
      status?: string;
      add_status?: number | null;
      cart_status?: number | null;
      cart_item_count?: number | null;
      checkout_handoff_status?: number | null;
      detail?: string | null;
    } | null;
    ghost_scripts?: {
      external_hosts?: number;
      head_blocking_count?: number;
      async_load_count?: number;
      async_load_urls?: number;
      dead_hosts?: number;
      dead_script_endpoints?: number;
    } | null;
    crawler?: {
      checked_count?: number;
      urls_sampled?: number;
      broken_count?: number;
    } | null;
    pdp_audit?: {
      handle?: string | null;
      has_buy_button?: boolean;
      has_express_wallet?: boolean;
    } | null;
    ai_readability?: {
      llms_txt_status?: number | null;
      llms_txt_customized?: boolean;
      robots_ai_allowed?: boolean;
    } | null;
  } | null;
  checks: StorefrontCheckItem[];
  remediation_plan?: StorefrontRemediationPlan | null;
  score_delta?: StorefrontScoreDelta | null;
  compare_report?: StorefrontScanV2 | null;
}

export interface RevStorefrontStoreSummary {
  label?: string | null;
  name?: string | null;
  url?: string | null;
  status?: string | null;
  error?: string | null;
  is_shopify?: boolean | null;
  score?: number | null;
  score_band?: string | null;
  pillars?: StorefrontPillarScores | null;
}

export interface RevStorefrontReview {
  kind?: string | null;
  status?: string | null;
  stores?: RevStorefrontStoreSummary[];
  scan_v2?: StorefrontScanV2 | null;
  correlated_telemetry?: StorefrontCorrelatedTelemetry | null;
  model_status?: string | null;
  duration_ms?: number | null;
}

export type RevStreamName =
  | "accepted" | "meta" | "warming" | "plan" | "step" | "evidence" | "final"
  | "error" | "cancelled";

export interface RevStreamHandlers {
  onAccepted?: (data: unknown) => void;
  /**
   * The reasoning service is waking (Render free-plan cold start) and this turn
   * is waiting for it. Sent at most once per turn, only when a wake is real.
   */
  onWarming?: (data: { reason: string; expected_max_ms?: number }) => void;
  onMeta?: (data: { conversation_id: string; correlation_id?: string; execution_id?: string }) => void;
  onPlan?: (data: {
    investigation_id?: string;
    intent?: string;
    label?: string;
    steps: InvestigationStep[];
    period?: EvidencePeriod;
  }) => void;
  onStep?: (step: InvestigationStep) => void;
  onEvidence?: (data: NonNullable<RevAnswerPayload["evidence"]>) => void;
  onFinal?: (data: RevAnswerPayload) => void;
}

export interface RevStreamRequest {
  message: string;
  conversationId?: string | null;
  findingId?: string | null;
  reuseUserMessage?: boolean;
  /** "voice" when Rev's voice asked this during a live call (annotation only). */
  inputMode?: "voice";
  /** Stable across retries of this logical submission. */
  requestId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  inactivityTimeoutMs?: number;
  handlers: RevStreamHandlers;
}

export class RevStreamError extends Error {
  code: string;
  status: number;
  retryable?: boolean;
  correlationId?: string;
  executionId?: string;
  failure?: Record<string, unknown>;
  /** Set when the server accepted and persisted the turn before failing it. */
  conversationId?: string;
  /** The server replayed an already-recorded outcome for this request id. */
  idempotentReplay?: boolean;

  constructor(code: string, message: string, status = 0, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "RevStreamError";
    this.code = code;
    this.status = status;
    this.retryable = typeof details.retryable === "boolean" ? details.retryable : undefined;
    this.correlationId = typeof details.correlation_id === "string" ? details.correlation_id : undefined;
    this.executionId = typeof details.execution_id === "string" ? details.execution_id : undefined;
    this.failure = isRecord(details.failure) ? details.failure : undefined;
    this.conversationId = typeof details.conversation_id === "string" ? details.conversation_id : undefined;
    this.idempotentReplay = details.idempotent_replay === true;
  }
}

export function createSseParser(onEvent: (event: string, data: unknown) => void) {
  let buffer = "";
  return {
    push(chunk: string) {
      if (!chunk) return;
      buffer += chunk;
      let boundary = /\r?\n\r?\n/.exec(buffer);
      while (boundary) {
        parseFrame(buffer.slice(0, boundary.index));
        buffer = buffer.slice(boundary.index + boundary[0].length);
        boundary = /\r?\n\r?\n/.exec(buffer);
      }
    },
    flush() {
      const remaining = buffer;
      buffer = "";
      parseFrame(remaining);
    },
  };

  function parseFrame(raw: string) {
    if (!raw || !raw.trim()) return;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim() || "message";
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    if (!dataLines.length) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }
    onEvent(event, parsed);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read a refused stream request's error, whichever envelope the server used.
 *
 * Most routes answer `{ error: { code, message } }`. Middleware that runs before
 * the Rev controller does not: the subscription gate answers
 * `{ code: "SUBSCRIPTION_EXPIRED", error: "<sentence>" }`. Reading only the first
 * shape turned a lapsed trial into "Rev couldn't start this answer" with a
 * "Try again" that could never work.
 */
export function streamStartError(body: unknown): { code: string | null; message: string | null } {
  if (!isRecord(body)) return { code: null, message: null };
  const nested = isRecord(body.error) ? body.error : null;
  const code = typeof nested?.code === "string" && nested.code
    ? nested.code
    : typeof body.code === "string" && body.code ? body.code : null;
  const message = typeof nested?.message === "string" && nested.message
    ? nested.message
    : typeof body.error === "string" && body.error ? body.error : null;
  return { code, message };
}

/**
 * Open a streaming investigation. Resolves when the server closes the stream.
 * Cancellation is signalled through `signal` (the Stop button aborts it).
 */
export async function streamRevAnswer({
  message, conversationId, findingId, reuseUserMessage, inputMode, requestId, signal, handlers,
  timeoutMs = 130000, inactivityTimeoutMs = 45000,
}: RevStreamRequest): Promise<{ conversationId: string | null; completed: boolean }> {
  const submissionId = requestId ?? crypto.randomUUID();
  const authHeaders = await getStreamingAuthHeaders();
  const controller = new AbortController();
  let timedOut = false;
  const onUserAbort = () => controller.abort();
  signal?.addEventListener("abort", onUserAbort, { once: true });
  if (signal?.aborted) controller.abort();
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, timeoutMs));
  let inactivity = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, inactivityTimeoutMs));
  const clearTimers = () => {
    clearTimeout(timeout);
    clearTimeout(inactivity);
    signal?.removeEventListener("abort", onUserAbort);
  };
  let response: Response;
  try {
    response = await fetch(`${getApiBaseUrl()}/rev/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "X-Request-ID": submissionId,
        "X-Correlation-ID": submissionId,
        ...authHeaders,
      },
      credentials: "include",
      signal: controller.signal,
      body: JSON.stringify({
        message,
        request_id: submissionId,
        ...(conversationId ? { conversation_id: conversationId } : {}),
        ...(findingId ? { finding_id: findingId } : {}),
        ...(reuseUserMessage ? { reuse_user_message: true } : {}),
        ...(inputMode === "voice" ? { input_mode: "voice" } : {}),
      }),
    });
  } catch (error) {
    clearTimers();
    if (timedOut) throw new RevStreamError("INTELLIGENCE_TIMEOUT", "Rev took too long to respond. No answer was completed; please retry.");
    if (signal?.aborted) return { conversationId: conversationId ?? null, completed: false };
    throw error;
  }

  if (!response.ok) {
    clearTimers();
    if (response.status === 401) handleUnauthorized();
    let code = "STREAM_START_FAILED";
    let detail = "Rev could not start this response. Please try again.";
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // keep defaults
    }
    const parsed = streamStartError(body);
    if (parsed.code) code = parsed.code;
    if (parsed.message) detail = parsed.message;
    // 402 is the subscription gate: the workspace is read-only, not broken.
    // Tell the shell the same way api.ts does, so the plan state updates at once.
    if (response.status === 402) announceSubscriptionBlock(response.status, body);
    throw new RevStreamError(code, detail, response.status);
  }
  if (!response.body) {
    clearTimers();
    throw new RevStreamError("STREAM_UNSUPPORTED", "Streaming is not available in this browser.", 0);
  }

  let resolvedConversationId = conversationId ?? null;
  let completed = false;
  let streamError: RevStreamError | null = null;

  const parser = createSseParser((event, raw) => {
    const data = isRecord(raw) ? raw : {};
    switch (event as RevStreamName) {
      case "accepted":
        handlers.onAccepted?.(data);
        break;
      case "meta":
        if (typeof data.conversation_id === "string") {
          resolvedConversationId = data.conversation_id;
          handlers.onMeta?.({
            conversation_id: data.conversation_id,
            correlation_id: typeof data.correlation_id === "string" ? data.correlation_id : undefined,
            execution_id: typeof data.execution_id === "string" ? data.execution_id : undefined,
          });
        }
        break;
      case "warming":
        handlers.onWarming?.({
          reason: typeof data.reason === "string" && data.reason ? data.reason : "python_cold_start",
          expected_max_ms: typeof data.expected_max_ms === "number" ? data.expected_max_ms : undefined,
        });
        break;
      case "plan":
        handlers.onPlan?.({
          investigation_id: typeof data.investigation_id === "string" ? data.investigation_id : undefined,
          intent: typeof data.intent === "string" ? data.intent : undefined,
          label: typeof data.label === "string" ? data.label : undefined,
          steps: Array.isArray(data.steps) ? (data.steps as InvestigationStep[]) : [],
          period: isRecord(data.period) ? (data.period as unknown as EvidencePeriod) : undefined,
        });
        break;
      case "step":
        if (typeof data.tool === "string") {
          handlers.onStep?.({
            id: typeof data.id === "string" ? data.id : String(data.tool),
            tool: String(data.tool),
            label: typeof data.label === "string" ? data.label : String(data.tool).replace(/_/g, " "),
            status: (["pending", "running", "completed", "failed", "skipped"].includes(String(data.status))
              ? String(data.status)
              : "running") as InvestigationStep["status"],
            detail: typeof data.detail === "string" ? data.detail : null,
          });
        }
        break;
      case "evidence":
        handlers.onEvidence?.(data as unknown as NonNullable<RevAnswerPayload["evidence"]>);
        break;
      case "final": {
        // A terminal server error cannot be reversed by trailing bytes.
        if (streamError) break;
        const payload = data as unknown as RevAnswerPayload;
        // Only a complete, well-formed final envelope is authoritative. Never
        // render partial JSON or treat an empty/malformed final as success.
        if (payload.success !== true || typeof payload.conversation_id !== "string"
          || typeof payload.text !== "string" || typeof payload.response_type !== "string") {
          streamError = new RevStreamError("MALFORMED_RESPONSE", "Rev returned an incomplete response. Your question is preserved; please retry.");
          break;
        }
        resolvedConversationId = payload.conversation_id;
        completed = true;
        handlers.onFinal?.(payload);
        break;
      }
      case "error":
        streamError = new RevStreamError(
          typeof data.code === "string" ? data.code : "STREAM_FAILED",
          typeof data.message === "string" ? data.message : "Rev could not complete this response.",
          0,
          data,
        );
        break;
      case "cancelled":
        if (typeof data.conversation_id === "string") {
          resolvedConversationId = data.conversation_id;
        }
        break;
      default:
        break;
    }
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      clearTimeout(inactivity);
      inactivity = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, inactivityTimeoutMs));
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.flush();
  } catch (error) {
    if (timedOut) throw new RevStreamError("INTELLIGENCE_TIMEOUT", "Rev took too long to respond. No answer was completed; please retry.");
    if ((error as Error).name === "AbortError" && signal?.aborted) {
      return { conversationId: resolvedConversationId, completed: false };
    }
    throw error;
  } finally {
    clearTimers();
    try { reader.releaseLock(); } catch { /* noop */ }
  }

  if (streamError) throw streamError;
  if (!completed) throw new RevStreamError(
    "MALFORMED_RESPONSE",
    "Rev closed the stream without a completed response. Your question is preserved; please retry.",
  );
  return { conversationId: resolvedConversationId, completed };
}

// ── Response mode contract (REV-CONVERSATION-EXPERIENCE-SPEC v1.0.0 §2) ──────
// The backend assigns the presentation mode from deterministic guards; the
// frontend validates it and falls back rather than trusting an unknown value.
export type RevResponseMode =
  | "conversational" | "quick_verification" | "insight" | "investigation"
  | "comparison" | "recommendation" | "insufficient_evidence";

const RESPONSE_MODES: readonly string[] = [
  "conversational", "quick_verification", "insight", "investigation",
  "comparison", "recommendation", "insufficient_evidence",
];

export type RevAnswerPayloadWithMode = RevAnswerPayload & {
  response_mode?: unknown;
  mode_reason?: unknown;
};

export function responseModeOf(payload: unknown): RevResponseMode | null {
  const mode = (payload as { response_mode?: unknown } | null)?.response_mode;
  return typeof mode === "string" && RESPONSE_MODES.includes(mode)
    ? (mode as RevResponseMode)
    : null;
}
