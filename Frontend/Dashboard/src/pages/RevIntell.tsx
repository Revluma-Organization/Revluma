/**
 * Rev Intell — Production Frontend
 * Phase 4 complete: real API, URL-based conversation routing, adaptive rendering
 *
 * Architecture:
 *   URL is the source of truth for active conversation.
 *   /dashboard/rev-intell           → welcome screen, no conversation
 *   /dashboard/rev-intell/:id       → load and display that conversation
 *
 *   Refresh preserves conversation.
 *   Browser back/forward works.
 *   Direct URL access works.
 *   Tenant isolation: conversations verified server-side.
 */

import {
  useState, useRef, useEffect, useLayoutEffect, useCallback, FC,
  useMemo, useId,
} from "react";
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from "framer-motion";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { createPortal } from "react-dom";
import { Link, useParams, useNavigate, useSearchParams } from "react-router-dom";
import {
  Plus, X, Copy, Check, ArrowUp,
  RotateCcw, TrendingUp, ShoppingCart, Users, BarChart2,
  Zap, RefreshCw, Mic, AudioLines, Pencil,
  Trash2, ImageIcon, AlertCircle, RefreshCcw, Square, Search,
  ThumbsUp, ThumbsDown, Volume2, CheckCircle2, History, ShieldCheck,
} from "lucide-react";
import { revConversationRoute } from "@/lib/workspaceNavigation";
import { historyGroupLabel } from "@/lib/revHistory";
import { formatSourceLabel, getSeverityMeta } from "@/components/command-center/findingDisplay";
import { explainWorkspaceError, isKnownWorkspaceCode, merchantMessage } from "@/lib/workspaceCommunication";
import { workspaceDesign } from "@/lib/workspaceDesign";
import { RevOrb } from "@/components/rev/RevOrb";
import { RevDotLoader } from "@/components/rev/RevDotLoader";
import { RevAnimatedTitle } from "@/components/rev/RevAnimatedTitle";
import { RevComposerAttachment, RevSentImage } from "@/components/rev/RevImageAttachment";
import { RevDictationBar } from "@/components/rev/RevDictationBar";
import { useDictation, DICTATION_ERROR_MESSAGES } from "@/lib/useDictation";
import { polishDictation } from "@/lib/dictationPolish";
import { useRevLiveCall, type CallEndedInfo, type CallSaveState, type RevLiveCall } from "@/lib/useRevLiveCall";
import { mergeTimeline, savedTranscriptEntry, type TranscriptEntry, type VoiceAskOutcome } from "@/lib/revLiveCall";
import { RevLiveCallBar, RevLiveCallStage, RevLiveTranscriptLine } from "@/components/rev/RevLiveCall";
import { prewarmRevOrb, prewarmRevOrbWhenIdle } from "@/components/rev/revOrbGL";
import { requestConversationTitle } from "@/lib/revTitle";
import { useAuth } from "@/context/AuthContext";
import { useThemeStore } from "@/store";
import api, { ApiError } from "@/lib/api";
import {
  UNKNOWN_STORE, buildStarters, hasSyncFailure, hasWebhookGap, isSyncIncomplete, isSyncNotStarted,
  isSyncStatusUnknown, isSyncStale, merchantActionRequired, dataStatusNote,
  storeContextFromResponse, storeLabel, type StoreContext, type StoreListResponse,
} from "@/lib/revStoreContext";
import { capabilityLabel, startCapabilityAuthorization } from "@/lib/shopifyAuthorization";
import { RevInvestigationView } from "@/components/rev/RevInvestigationView";
import { InvestigationTimeline } from "@/components/rev/InvestigationTimeline";
import { JumpToLatest } from "@/components/rev/JumpToLatest";
import EvidencePanel from "@/components/rev/EvidencePanel";
import { normaliseRevAnswer, coveredBy, legacyResponseToPayload, recordList, stringList, textValue } from "@/lib/revPresentation";
import RevMarkdown from "@/components/rev/RevMarkdown";
import {
  streamRevAnswer, RevStreamError,
  type RevAnswerPayload, type InvestigationStep, type SelectedFindingContext,
} from "@/lib/revStream";
import { classifyRevFailure, classifyRevResponseError, isAssertiveRevFailure } from "@/lib/revError";

// ── Types ─────────────────────────────────────────────────────────────────────

type ResponseType =
  | "chat" | "conversational" | "analysis" | "capability"
  | "clarification" | "knowledge" | "action_plan" | "error";

interface RevResponse {
  response_type:   ResponseType;
  text?:           string;
  situation?:      string;
  insight?:        string;
  implication?:    string;
  recommendation?: string;
  confidence?:     { score: number; basis: string };
  actions?:        Array<{ label: string; tool: string | null; params: Record<string, unknown> }>;
  agents_used?:    string[];
  warnings?:       string[];
}

interface Message {
  id:          string;
  role:        "user" | "rev";
  content:     string | RevResponse;
  timestamp:   Date;
  isStreaming?: boolean;
  hasError?:   boolean;
  errorCode?:  string;
  /** Whether a "Try again" action is an honest, recoverable recovery for this error. */
  retryable?:  boolean;
  /** Real rate-limit / service guidance (Retry-After) in seconds, when present. */
  retryAfterSeconds?: number | null;
  /** Only a pre-persistence rejection permits replacing a local failed attempt. */
  persistence?: "persisted" | "not-persisted" | "unknown";
  imageAssisted?: boolean;
  /** Local preview of an image sent this session (bytes are never persisted). */
  imagePreview?: string;
  /** Full evidence-bearing payload for this turn (streamed or rehydrated). */
  payload?:    RevAnswerPayload;
  /** Live investigation steps while the turn is streaming. */
  steps?:      InvestigationStep[];
  cancelled?:  boolean;
  /** The merchant's persisted thumbs rating for a Rev answer (ChatGPT-UI study §5). */
  feedback?:   "up" | "down" | null;
  /** Persisted sequence number when known — the older-history paging cursor. */
  sequence?:   number;
  /** Client clock when this live turn started (never set on rehydrated turns). */
  startedAt?:  number;
  /** Measured wall time from send to final answer, live turns only ("Worked for Ns"). */
  durationMs?: number;
  /** Asked out loud during a live voice call (Rev's voice delegated it here). */
  voice?: boolean;
  /** A saved spoken line from a call: rendered as a transcript line, never an answer card or a retry target. */
  transcript?: TranscriptEntry;
}

/** A question/answer turn (not a saved spoken line from a call). */
const isTurn = (message: Message) => !message.transcript;

/** Elapsed ms since a live turn started; undefined when the start is unknown. */
function elapsedSince(startedAt?: number): number | undefined {
  return typeof startedAt === "number" ? Math.max(0, Date.now() - startedAt) : undefined;
}

interface Conversation {
  id:               string;
  title:            string;
  message_count:    number;
  last_activity_at: string;
}

interface PersistedConversationMessage {
  id: string;
  role: string;
  content: unknown;
  created_at: string;
  has_error?: boolean;
  error_code?: string | null;
  feedback_rating?: string | null;
  sequence_number?: number;
  input_mode?: string | null;
  voice_kind?: string | null;
  voice_client_id?: string | null;
  voice_interrupted?: boolean | null;
}

interface FindingDetails {
  id: string;
  title: string;
  description?: string;
  status?: string;
  // Phase 5E: the server selects severity/type for every finding; the
  // investigation header renders them when present, never a fallback.
  severity?: string;
  type?: string;
  current_validity?: string;
  evidence?: { verified?: boolean };
}

interface PriorityFindingDetails {
  confidence?: { classification?: string };
  reporting_period?: FindingContext["reportingPeriod"];
  limitations?: string[];
  evidence?: { references?: Array<{ id?: unknown }> };
}

type RevTurnPayload = RevAnswerPayload & {
  situation?: string;
  insight?: string;
  implication?: string;
  recommendation?: string;
  confidence_score?: number;
  confidence_basis?: string;
  actions?: RevResponse["actions"];
  agents_used?: string[];
  meta?: { agents_used?: string[] };
  error?: { code?: string; message?: string };
};

interface FindingContext {
  id: string;
  title: string;
  description: string;
  lifecycleState?: string;
  currentValidity?: string;
  evidenceQuality?: string;
  severity?: string;
  findingType?: string;
  reportingPeriod?: { start: string | null; end: string | null; timezone: string } | null;
  confidence?: string;
  limitations?: string[];
  evidenceReferences?: string[];
}

const FINDING_ERRORS = ["INVALID_FINDING_ID", "FINDING_NOT_FOUND", "FINDING_EVIDENCE_UNVERIFIED"];
const EXPLICIT_FINDING_TOPIC_CHANGE = /\b(?:instead|new topic|different topic|leave (?:this|the) finding|unrelated question|forget (?:this|the) finding)\b/i;
const HISTORY_PAGE_SIZE = 20;
const MESSAGE_PAGE_SIZE = 50;
// Authoritative question-length bound. The backend `sanitiseMessage` caps a
// message at 2000 chars; the client enforces the SAME bound so a question is
// never submitted longer than it will be persisted (no silent truncation, no
// UI/DB inconsistency). A backend contract test asserts the two stay equal.
const MAX_QUESTION_LENGTH = 2000;
// Phase 5D: a true retry runs a full server investigation (up to the ~105s
// server budget), so it carries its own timeout rather than the shared 30s
// transport default, which would abort an honest long retry mid-answer.
const RETRY_REQUEST_TIMEOUT_MS = 120_000;

// Suggested opening questions for an empty conversation.
//
// `sub` is both the caption and the message sent to Rev, so each is written as a
// question a merchant would actually ask. Icons are restricted to those already
// imported from lucide-react above: an unimported identifier here is exactly the
// defect that made this component throw "ReferenceError: STARTERS is not defined".
//
// Every question is answerable from data Revluma is authorized to read, per the
// metric registry (python/src/intelligence/metric_registry.py). Deliberately
// absent: anything about profit or margin, because no unit-cost field exists in
// the schema and Rev must disclose that gap rather than answer a starter prompt
// with an invented figure.
const STARTERS = [
  { label: "This week",  sub: "What changed in my business this week?", icon: TrendingUp,   color: "#1F06AC" },
  { label: "Revenue",    sub: "Why did my revenue change?",             icon: Search,       color: "#2563EB" },
  { label: "Products",   sub: "Which products are underperforming?",    icon: BarChart2,    color: "#0F172A" },
  { label: "Carts",      sub: "Where are carts being abandoned?",       icon: ShoppingCart, color: "#1F06AC" },
  { label: "Customers",  sub: "Which customers buy repeatedly?",        icon: Users,        color: "#2563EB" },
  { label: "Priorities", sub: "What should I focus on first?",          icon: Zap,          color: "#0F172A" },
];

// Use the installed dialog primitive for focus trapping and background isolation.
function ModalSurface({ children, onClose, hasDescription = false, returnFocusTo, ...props }: Omit<React.ComponentProps<typeof motion.div>, "children"> & {
  children: React.ReactNode; onClose: () => void; hasDescription?: boolean; returnFocusTo?: HTMLElement | null;
}) {
  const returnTo = useRef(returnFocusTo ?? document.activeElement as HTMLElement | null);
  return <DialogPrimitive.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogPrimitive.Content asChild {...(hasDescription ? {} : { "aria-describedby": undefined })}
      onCloseAutoFocus={event => {
        event.preventDefault();
        const target = returnTo.current;
        if (target?.isConnected) target.focus();
        else Array.from(document.querySelectorAll<HTMLElement>('button[aria-current="page"], button[aria-label="Open conversation history"], [data-rev-history] button'))
          .find(element => element.getClientRects().length > 0)?.focus();
      }}>
      <motion.div data-rev-modal="" {...props}><DialogPrimitive.Title className="sr-only">{props["aria-label"] || "Conversation options"}</DialogPrimitive.Title>{children}</motion.div>
    </DialogPrimitive.Content>
  </DialogPrimitive.Root>;
}

function LoadMore({ available, loading, error, onLoad, label }: {
  available: boolean; loading: boolean; error: string | null; onLoad: () => void; label: string;
}) {
  return <div className="px-3 py-2 text-xs">
    {error && <p role="alert">{error}</p>}
    {available && <button onClick={onLoad} disabled={loading}
      className="min-h-11 rounded-lg border border-current px-3 py-2"
      aria-label={error ? `Retry ${label.toLowerCase()}` : label}>
      {loading ? <span role="status">Loading…</span> : error ? 'Retry' : label}
    </button>}
  </div>;
}
function responseErrorCode(error: unknown): string | undefined {
  if (error instanceof RevStreamError) return error.code;
  if (error instanceof ApiError) {
    const body = error.body as { error?: { code?: unknown } } | undefined;
    if (typeof body?.error?.code === "string") return body.error.code;
  }
  return undefined;
}

// ── Error message mapper ──────────────────────────────────────────────────────

// The closed code/status → merchant message map is the single source of truth and
// lives here, delegating to the shared workspace-language classifier
// (explainWorkspaceError / merchantMessage, Task 226) plus a small set of
// Rev-specific overrides. revError.ts decides ONLY recoverable / retryable /
// Retry-After / assertive (never message text), so the two can never drift: a
// failure's wording always comes from cleanError, its recovery semantics from
// revError.ts.
// `code` is normally a structured backend code string, but a raw transport failure
// reaches us as an ApiError (or a status string / { status }), so it is normalised
// into the explainWorkspaceError reason it understands. A numeric status string is
// coerced to a number so the shared classifier can map it to a *distinct* message
// (404→not_found, 429→rate_limited, 503→unavailable, …) rather than the generic 500.
function cleanError(code?: string | { status?: number } | (ApiError & { status?: number }), _raw?: string): string {
  const statusFromErr =
    code && typeof code === "object" && "status" in code &&
    typeof (code as { status: unknown }).status === "number"
      ? (code as { status: number }).status
      : null;
  const statusNum =
    statusFromErr ?? (typeof code === "string" && /^\d+$/.test(code.trim()) ? Number(code.trim()) : null);
  const reason =
    (code && typeof code === "object")
      ? code
      : (statusNum !== null
          ? { status: statusNum }
          : (code
              ? { code, status: code === "UNAUTHORIZED" ? 401 : undefined }
              : { status: 500 }));
  const common = explainWorkspaceError(reason);
  const revSpecific: Record<string, string> = {
    INTELLIGENCE_AUTH_FAILED: "Rev Intelligence isn’t available right now. Your store connection has not been changed; try again shortly.",
    INTELLIGENCE_NOT_CONFIGURED: "Rev Intelligence is being set up. Check back shortly.",
    READ_ONLY: merchantMessage("read_only").body,
    NOTHING_TO_RETRY: "There is no earlier answer to retry yet.",
    INVALID_FINDING_ID: "That finding link isn’t valid. Return to Command Center and choose a current finding.",
    FINDING_NOT_FOUND: merchantMessage("not_found").body,
    FINDING_EVIDENCE_UNVERIFIED: "Revluma hasn’t verified this finding’s evidence yet, so Rev won’t treat it as fact.",
    STREAM_START_FAILED: "Rev couldn’t start this answer. Your question is preserved; try again.",
    STREAM_UNSUPPORTED: "This browser can’t receive Rev’s live answer. Use a current browser and try again.",
    VALIDATION_ERROR: merchantMessage("validation").body,
    // Server-side outcomes reported on an accepted stream. These must never be
    // presented as a connection problem on the merchant's side.
    PROVIDER_FAILURE: "Rev’s AI service couldn’t complete this answer. Your question is saved; nothing in your store was changed.",
    INVESTIGATION_FAILED: "Rev couldn’t complete this answer. Your question is saved; try again.",
    STREAM_FAILED: "Rev couldn’t complete this answer. Your question is saved; try again.",
    MALFORMED_RESPONSE: "Rev returned an incomplete answer. Your question is saved; try again.",
    REV_TURN_IN_PROGRESS: "Rev is still working on this question. Wait a moment, then refresh the conversation.",
    SUBMISSION_NOT_ACCEPTED: "Rev couldn’t accept this question. Try sending it again.",
    RETRY_NOT_ELIGIBLE: "This answer can’t be retried as-is. Rephrase the question or try again later.",
    RETRY_ALREADY_COMPLETED: "This answer already completed. The conversation has been refreshed to show it.",
    RETRY_IMAGE_REQUIRED: "This question was asked with an image. Re-attach the image and send it again.",
  };
  if (typeof code === "string" && revSpecific[code]) return revSpecific[code];
  // A structured code the server sent is a server outcome: an unmapped one is a
  // failed request, not a browser connectivity problem.
  if (typeof code === "string" && !/^\d+$/.test(code.trim()) && !isKnownWorkspaceCode(code)) {
    return merchantMessage("failed").body;
  }
  return common.body;
}

// Centralizes the failed-turn message across both catches (the api.post reject and
// the stream reject). A structured/stream error code wins; an ApiError maps by its
// numeric HTTP status through cleanError (so 404/429/502-504 stay distinct); a plain
// transport/network error (no code, no status) uses the long-standing closed fallback.
function revTurnMessage(code: string | undefined | null, err: unknown): string {
  if (err instanceof RevStreamError) return cleanError(err.code, err.message);
  if (code) return cleanError(code);
  if (err instanceof ApiError) return cleanError(err);
  return "Rev is taking a moment. Please try again shortly.";
}


// ── Orb components ────────────────────────────────────────────────────────────

// The plasma orb animates itself; the hero adds only a slow float.
function OrbHero({ size = 90 }: { size?: number }) {
  const orb = Math.round(size * 1.35);
  return (
    <motion.div style={{ position: "relative", width: orb, height: orb, flexShrink: 0 }}
      animate={{ y: [0, -4, 0] }} transition={{ duration: 4, repeat: Infinity, ease: "easeInOut" }}>
      <RevOrb size={orb} alt="Rev" />
    </motion.div>
  );
}

// ── Retry with an honest rate-limit countdown ─────────────────────────────────
// A 429 / 5xx carries a real Retry-After: the control is disabled and counts
// down rather than firing an immediate retry loop or fabricating progress. A
// permanent failure never renders a retry control at all (see the error bubble).
function RetryAfterButton({ seconds, onRetry, disabled, label, isDark }: {
  seconds: number | null | undefined; onRetry: () => void; disabled?: boolean; label: string; isDark: boolean;
}) {
  const [remaining, setRemaining] = useState(() => Math.max(0, Math.floor(seconds ?? 0)));
  const waiting = remaining > 0;
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => setRemaining(r => (r > 1 ? r - 1 : 0)), 1000);
    return () => window.clearInterval(id);
  }, [waiting]);
  const blocked = disabled || waiting;
  return (
    <button type="button" onClick={onRetry} disabled={blocked}
      aria-label={waiting ? `Retry in ${remaining} seconds` : label}
      style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 12px", borderRadius: 999,
        fontSize: "0.78rem", fontWeight: 600, background: "rgba(220,38,38,0.1)", color: isDark ? "#fca5a5" : "#b91c1c",
        border: "1px solid rgba(220,38,38,0.25)", cursor: blocked ? "not-allowed" : "pointer",
        opacity: blocked ? 0.7 : 1, fontFamily: "inherit" }}>
      <RefreshCcw size={12} />{waiting ? `${label} in ${remaining}s` : label}
    </button>
  );
}

// ── Message bubble ────────────────────────────────────────────────────────────

function answerCopyText(message: Message): string {
  const payload = normaliseRevAnswer(message.payload ?? message.content);
  if (!payload) return textValue(message.content);
  const blocks = [textValue(payload.text)].filter(Boolean);
  let shown = blocks.join("\n\n");
  for (const key of ["situation", "insight", "implication", "recommendation"] as const) {
    const text = textValue(payload.response?.[key]);
    if (!text || coveredBy(shown, text)) continue;
    blocks.push(`${key[0].toUpperCase() + key.slice(1)}\n${text}`);
    shown += `\n${text}`;
  }
  const appendList = (label: string, values: string[]) => {
    const entries = [...new Set(values.filter(text => text.trim() && !coveredBy(shown, text)))];
    if (entries.length) blocks.push(`${label}\n${entries.map(text => `- ${text}`).join("\n")}`);
  };
  appendList("Facts", [...recordList<{ text?: unknown }>(payload.facts), ...recordList<{ text?: unknown }>(payload.comparison_facts)].map(item => textValue(item.text)));
  appendList("Hypotheses — not verified", recordList<{ statement?: unknown }>(payload.hypotheses).map(item => textValue(item.statement)));
  appendList("Unknowns and limits", stringList(payload.unknowns));
  appendList("Warnings", [...stringList(payload.warnings), ...stringList(payload.response?.warnings)]);
  const recommendations = recordList<{ label?: unknown; why?: unknown; measure?: unknown }>(payload.recommendations).flatMap(item => {
    const parts = [item.label, item.why, item.measure].map(textValue).filter(Boolean);
    return parts.length && !parts.every(text => coveredBy(shown, text)) ? [parts.join("\n")] : [];
  });
  if (recommendations.length) blocks.push(`Recommended next steps\nRecommendations only. Nothing was changed or sent.\n${recommendations.join("\n\n")}`);
  return blocks.join("\n\n");
}

function formatWorkDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/**
 * One icon button in the answer action dock (ChatGPT-UI study §5). Icon-only
 * with an accessible name and a native tooltip; 36px on fine pointers and the
 * 44px touch floor on coarse ones (see the workspace style block).
 */
function DockButton({ label, onClick, disabled, active, pressed, isDark, t1, t2, children }: {
  label: string; onClick: () => void; disabled?: boolean; active?: boolean; pressed?: boolean;
  isDark: boolean; t1: string; t2: string; children: React.ReactNode;
}) {
  const accent = isDark ? "#b4a8ff" : "#1F06AC";
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label}
      aria-pressed={pressed}
      className="rev-dock-btn flex items-center justify-center rounded-lg transition-colors disabled:opacity-40"
      style={{ color: active ? accent : t2, background: "transparent", fontFamily: "inherit" }}
      onMouseEnter={e => { if (!active) e.currentTarget.style.color = t1; e.currentTarget.style.background = isDark ? "rgba(255,255,255,0.06)" : "rgba(16,24,40,0.05)"; }}
      onMouseLeave={e => { if (!active) e.currentTarget.style.color = t2; e.currentTarget.style.background = "transparent"; }}>
      {children}
    </button>
  );
}

function Bubble({ msg, latest = false, onCopy, onRetry, retryLabel, onSend, onOpenEvidence, evidenceOpen, actionsDisabled, onFeedback, speechSupported, speaking, onReadAloud, isDark, t1, t2 }: {
  msg: Message; onCopy: (t: string) => void;
  /** The newest Rev turn keeps its dock visible; older ones reveal on hover/focus (fine pointers only). */
  latest?: boolean;
  onRetry: () => void; onSend?: (text: string) => void;
  retryLabel?: string;
  actionsDisabled?: boolean;
  onOpenEvidence?: (messageId: string) => void; evidenceOpen?: boolean;
  onFeedback: (msg: Message, rating: "up" | "down") => void;
  speechSupported: boolean; speaking: boolean;
  onReadAloud: (msg: Message) => void;
  isDark: boolean; t1: string; t2: string;
}) {
  const isRev = msg.role === "rev";
  const [copiedHere, setCopiedHere] = useState(false);
  const copyTimer = useRef<number | null>(null);
  useEffect(() => () => { if (copyTimer.current !== null) window.clearTimeout(copyTimer.current); }, []);

  // User turn: a tonal bubble, right-aligned (ChatGPT-UI study §3). Tone, not
  // a saturated gradient, so the answer stays the visual focus.
  // A question Rev's voice passed to the investigation during a call: a quiet
  // marker (the spoken words are in the call transcript) above the answer.
  if (!isRev && msg.voice) return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      className="rev-turn rev-turn-user flex justify-end mb-4">
      <div data-rev-user-message="" data-rev-voice-question=""
        className="flex max-w-[85%] items-start gap-2 rounded-2xl px-3.5 py-2 text-[0.8rem] leading-snug break-words [overflow-wrap:anywhere] sm:max-w-[70%]"
        style={{ border: `1px solid ${isDark ? "#262626" : "#E4E1F7"}`, color: t2 }}>
        <AudioLines size={13} className="mt-[2px] shrink-0" aria-hidden="true" style={{ color: isDark ? "#B4A8FF" : "#2B13CF" }} />
        <span><span className="font-semibold" style={{ color: t1 }}>Asked by voice: </span>{typeof msg.content === "string" ? msg.content : ""}</span>
      </div>
    </motion.div>
  );

  if (!isRev) return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      className="rev-turn rev-turn-user flex flex-col items-end gap-2 mb-6">
      {msg.imagePreview && <RevSentImage src={msg.imagePreview} isDark={isDark} />}
      <div data-rev-user-message className="max-w-[85%] sm:max-w-[70%] px-4 py-2.5 rounded-3xl text-[0.94rem] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
        style={{ background: isDark ? "rgba(255,255,255,0.08)" : "#ECE9FB", color: t1 }}>
        {typeof msg.content === "string" ? msg.content : ""}
      </div>
    </motion.div>
  );

  const stepCount = recordList<InvestigationStep>(msg.payload?.investigation?.steps ?? msg.steps).length;
  const copyAnswer = () => {
    onCopy(answerCopyText(msg));
    setCopiedHere(true);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedHere(false), 2000);
  };

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      data-latest={latest ? "true" : "false"}
      className="rev-turn rev-turn-rev flex gap-3 mb-8 group">
      <div className="flex-1 min-w-0">
        {/* "Thought for Ns", honestly: measured on this device from send to
            final answer, shown only for live turns that ran checks. */}
        {!msg.isStreaming && !msg.hasError && !msg.cancelled && typeof msg.durationMs === "number" && stepCount > 0 && (
          <p className="mb-2 flex items-center gap-1.5 text-[0.74rem]" style={{ color: t2 }} data-testid="rev-work-summary">
            <CheckCircle2 size={13} aria-hidden="true" />
            Worked for {formatWorkDuration(msg.durationMs)} · {stepCount} {stepCount === 1 ? "check" : "checks"}
          </p>
        )}

        {msg.isStreaming && (
          <RevDotLoader accessibleLabel="Rev is preparing a response" showHint={!msg.steps?.length} />
        )}

        {msg.isStreaming && !msg.payload && msg.steps && msg.steps.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <InvestigationTimeline steps={msg.steps} streaming dark={isDark} />
          </div>
        )}

        {msg.cancelled && !msg.isStreaming && (
          <div role="status" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
            padding: "10px 12px", borderRadius: 12,
            background: isDark ? "rgba(255,255,255,0.04)" : "#F9FAFB",
            border: `1px solid ${isDark ? "rgba(255,255,255,0.08)" : "#EAECF0"}` }}>
            <span style={{ fontSize: "0.82rem", color: t2 }}>Generation stopped.</span>
            <button onClick={onRetry} disabled={actionsDisabled}
              style={{ display: "inline-flex", alignItems: "center", gap: 5,
                padding: "5px 12px", borderRadius: 999, fontSize: "0.76rem", fontWeight: 600,
                background: "rgba(31,6,172,0.08)", color: isDark ? "#b4a8ff" : "#1F06AC",
                border: "1px solid rgba(31,6,172,0.2)", cursor: "pointer", fontFamily: "inherit" }}>
              <RefreshCcw size={11} />{retryLabel ?? "Regenerate"}
            </button>
          </div>
        )}

        {msg.hasError && !msg.isStreaming && (
          <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 10,
            padding: "12px 14px", borderRadius: 12,
            background: "rgba(220,38,38,0.06)", border: "1px solid rgba(220,38,38,0.18)" }}>
            <AlertCircle size={15} color="#dc2626" style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ flex: 1 }}>
              <p style={{ fontSize: "0.86rem", color: isDark ? "#fca5a5" : "#b91c1c", margin: "0 0 8px", fontWeight: 600 }}>
                {typeof msg.content === "string" ? msg.content : "Rev encountered an issue."}
              </p>
              {/* A manual "Try again" is an honest recovery for transient failures
                  (retryable) and for finding rejections, which support a
                  recover-in-place retry (fix the finding, re-send). It is not
                  offered for permanent 401/403/422 failures, where re-sending the
                  identical request is futile. */}
              {(msg.retryable !== false || (msg.errorCode && FINDING_ERRORS.includes(msg.errorCode))) && (
                <RetryAfterButton seconds={msg.retryAfterSeconds} onRetry={onRetry} disabled={actionsDisabled}
                  label={retryLabel ?? "Try again"} isDark={isDark} />
              )}
            </div>
          </div>
        )}

        {/* Phase 5D: evidence received before a failure stays visible — real
            retrieved records are never hidden by the error state. */}
        {msg.hasError && !msg.isStreaming && msg.payload && (msg.payload.evidence?.items?.length || msg.payload.evidence?.comparison_items?.length) ? (
          <RevInvestigationView
            payload={msg.payload}
            streaming={false}
            evidenceOpen={evidenceOpen}
            onOpenEvidence={() => onOpenEvidence?.(msg.id)}
          />
        ) : null}

        {!msg.hasError && !msg.cancelled && msg.payload && (
          <RevInvestigationView
            payload={msg.payload}
            streaming={msg.isStreaming}
            dark={isDark}
            evidenceOpen={evidenceOpen}
            onOpenEvidence={() => onOpenEvidence?.(msg.id)}
            onFollowUp={actionsDisabled ? undefined : onSend}
          />
        )}

        {!msg.payload && !msg.isStreaming && !msg.hasError && !msg.cancelled && msg.content && (
          typeof msg.content === "object" && "response_type" in (msg.content as object)
            ? <RevInvestigationView
                payload={legacyResponseToPayload(msg.content)}
                dark={isDark}
                evidenceOpen={evidenceOpen}
                onOpenEvidence={() => onOpenEvidence?.(msg.id)}
                onFollowUp={actionsDisabled ? undefined : onSend}
              />
            : <RevMarkdown text={String(msg.content)} tone={isDark ? "dark" : "light"} />
        )}

        {!msg.isStreaming && !msg.hasError && !msg.cancelled && (
          <div className="rev-dock flex flex-wrap items-center gap-0.5 mt-2 -ml-2" role="group" aria-label="Answer actions">
            <DockButton label="Copy" onClick={copyAnswer} isDark={isDark} t1={t1} t2={t2} active={copiedHere}>
              {copiedHere ? <Check size={15} /> : <Copy size={15} />}
            </DockButton>
            {isRev && speechSupported && (
              <DockButton label={speaking ? "Stop reading aloud" : "Read aloud"} onClick={() => onReadAloud(msg)}
                active={speaking} isDark={isDark} t1={t1} t2={t2}>
                {speaking ? <Square size={13} /> : <Volume2 size={15} />}
              </DockButton>
            )}
            {isRev && msg.payload?.message_id && ([
              { rating: "up" as const, icon: ThumbsUp, label: "Helpful" },
              { rating: "down" as const, icon: ThumbsDown, label: "Not helpful" },
            ].map(({ rating, icon: Icon, label }) => {
              const active = msg.feedback === rating;
              return (
                <DockButton key={rating} label={label} onClick={() => onFeedback(msg, rating)}
                  disabled={actionsDisabled} active={active} pressed={active} isDark={isDark} t1={t1} t2={t2}>
                  <Icon size={15} fill={active ? "currentColor" : "none"} />
                </DockButton>
              );
            }))}
            <DockButton label={retryLabel ?? "Retry"} onClick={onRetry} disabled={actionsDisabled} isDark={isDark} t1={t1} t2={t2}>
              <RotateCcw size={15} />
            </DockButton>
          </div>
        )}
      </div>
    </motion.div>
  );
}


// ── Attach dropdown ───────────────────────────────────────────────────────────

function AttachMenu({ onFile, t1 }: {
  onFile: (event: React.ChangeEvent<HTMLInputElement>) => void; t1: string;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  return <>
    <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden" onChange={onFile} />
    <DropdownMenu>
      <DropdownMenuTrigger asChild><button aria-label="Attach image" title="Attach image"
        className="flex h-11 w-11 items-center justify-center rounded-lg" style={{ color: t1 }}><Plus size={17} /></button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => fileRef.current?.click()} className="min-h-11"><ImageIcon size={15} className="mr-2" />Attach image (up to 5 MB)</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
}

// ── Input toolbar ─────────────────────────────────────────────────────────────

// After a call: why it ended (limit, another tab, dropped) or why it could
// not start (microphone blocked, unsupported, unavailable). Dismissible.
function RevCallNotice({ call, isDark, t2 }: { call: RevLiveCall; isDark: boolean; t2: string }) {
  const text = call.inCall ? null : call.error ?? call.notice;
  if (!text) return null;
  const isError = Boolean(call.error);
  return (
    <div role={isError ? "alert" : "status"} data-rev-call-notice=""
      className="mb-2 flex items-start gap-2 rounded-2xl px-3.5 py-2.5 text-[0.8rem] leading-snug"
      style={{ background: isError ? "rgba(220,38,38,0.06)" : (isDark ? "rgba(255,255,255,0.04)" : "#F4F2FD"),
        border: `1px solid ${isError ? "rgba(220,38,38,0.2)" : (isDark ? "#262626" : "#E4E1F7")}`,
        color: isError ? (isDark ? "#fca5a5" : "#b91c1c") : t2 }}>
      {isError ? <AlertCircle size={14} className="mt-[1px] shrink-0" aria-hidden="true" />
        : <AudioLines size={14} className="mt-[1px] shrink-0" aria-hidden="true" />}
      <span className="min-w-0 flex-1">{text}</span>
      <button type="button" onClick={call.dismiss} aria-label="Dismiss call message"
        className="-my-1 -mr-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6F66FF] dark:hover:bg-white/10">
        <X size={13} />
      </button>
    </div>
  );
}

function InputToolbar({ inputRef, value, onChange, onKeyDown, onPaste, onDictate, placeholder, disabled, sendDisabled,
  onSend, onFile, onStop, thinking, attachment, onRemoveAttachment, onCall, callSupported = true, card, border, t1, t2, isDark, maxLength = MAX_QUESTION_LENGTH }: {
  inputRef: React.RefObject<HTMLTextAreaElement>;
  value: string; onChange: React.ChangeEventHandler<HTMLTextAreaElement>;
  onKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement>;
  onPaste?: React.ClipboardEventHandler<HTMLTextAreaElement>;
  /** Receives the composer text while the merchant dictates (live words). */
  onDictate?: (text: string) => void;
  /** The pending image, shown inside the composer (which grows to hold it). */
  attachment?: { preview: string; name: string } | null; onRemoveAttachment?: () => void;
  placeholder: string; disabled?: boolean; sendDisabled?: boolean; maxLength?: number;
  onSend: () => void; onFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onStop?: () => void; thinking: boolean;
  /** Start a live voice call with Rev. */
  onCall?: () => void; callSupported?: boolean;
  card: string; border: string; t1: string; t2: string; isDark: boolean;
}) {
  // `over` is strictly beyond the bound (the textarea maxLength normally makes
  // this unreachable; it guards the programmatic/paste edge). Exactly at the
  // bound a question is still valid, so no "shorten" warning is shown there.
  const over = value.length > maxLength;
  const nearCap = value.length > maxLength - 120;
  // Pill composer (ChatGPT-UI study §7): one line at rest, grows with the
  // question up to ~8 lines, then scrolls. Height follows content, never a
  // fixed two-row box.
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight || 0, 208)}px`;
  }, [value, inputRef]);

  // Voice input (ChatGPT-style dictation, words stream into the field live).
  // See lib/useDictation.ts for the engine and RevDictationBar for the UI.
  const dictation = useDictation({ value, onChange: text => onDictate?.(text), maxLength, polish: polishDictation });
  const dictating = dictation.active;
  const voiceBlocked = Boolean(disabled || thinking || !onDictate);
  const { stop: stopDictation, cancel: cancelDictation, clearError: clearDictationError } = dictation;
  const focusFieldEnd = useCallback(() => {
    window.requestAnimationFrame(() => {
      const field = inputRef.current;
      if (!field) return;
      field.focus();
      const end = field.value.length;
      try { field.setSelectionRange(end, end); } catch { /* not focusable yet */ }
    });
  }, [inputRef]);
  const finishDictation = useCallback(() => { stopDictation(); focusFieldEnd(); }, [stopDictation, focusFieldEnd]);
  const haltDictation = useCallback(() => stopDictation({ polish: false }), [stopDictation]);
  const abandonDictation = useCallback(() => { cancelDictation(); focusFieldEnd(); }, [cancelDictation, focusFieldEnd]);
  // Generation starting or the composer locking always ends dictation.
  useEffect(() => { if (voiceBlocked) haltDictation(); }, [voiceBlocked, haltDictation]);
  const startDictation = () => {
    void dictation.start();
    // Keep keyboard focus in the field (the mic button is replaced by the
    // recording bar): Enter still sends, Escape cancels.
    focusFieldEnd();
  };
  const dictationErrorId = useId();
  const handleFieldKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement> = event => {
    // Sending mid-dictation keeps what was transcribed, then sends it.
    // No polish pass: the question is sent as shown.
    if (dictating && event.key === "Enter" && !event.shiftKey) stopDictation({ polish: false });
    onKeyDown(event);
  };
  const handleFieldChange: React.ChangeEventHandler<HTMLTextAreaElement> = event => {
    if (dictation.error) clearDictationError();
    onChange(event);
  };
  return (
    <div className="rev-composer rounded-[26px] overflow-visible transition-shadow focus-within:ring-2 focus-within:ring-[#1F06AC]/20"
      style={{ background: card, border: `1px solid ${over ? "#dc2626" : border}`,
        boxShadow: isDark ? "0 10px 30px rgba(0,0,0,0.35)" : "0 1px 2px rgba(16,24,40,0.04), 0 10px 28px -12px rgba(16,24,40,0.14)" }}>
      {/* Attachment row (ChatGPT composer study): the thumbnail sits inside
          the box above the field and the composer grows to make room. */}
      <AnimatePresence initial={false}>
        {attachment && (
          <motion.div key="attachment" className="overflow-hidden"
            initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}>
            <RevComposerAttachment src={attachment.preview} name={attachment.name}
              onRemove={() => { onRemoveAttachment?.(); inputRef.current?.focus(); }} isDark={isDark} />
          </motion.div>
        )}
      </AnimatePresence>
      <textarea ref={inputRef} value={value} onChange={handleFieldChange} onKeyDown={handleFieldKeyDown} onPaste={onPaste}
        placeholder={dictating ? "Listening…" : placeholder} aria-label="Message Rev" rows={1} disabled={disabled}
        readOnly={dictating} aria-describedby={dictation.error ? dictationErrorId : undefined}
        maxLength={maxLength}
        className="block w-full bg-transparent text-[0.95rem] outline-none focus-visible:!outline-none resize-none px-5 pt-4 pb-1 max-h-52 [scrollbar-width:thin] leading-relaxed"
        style={{ color: t1, minHeight: 28 }} />
      {nearCap && (
        <p className="m-0 px-5 pb-1 text-[0.68rem] tabular-nums" aria-live="polite"
          style={{ color: over ? "#dc2626" : t2 }}>
          {value.length} / {maxLength}{over ? " — shorten to send" : ""}
        </p>
      )}
      {dictation.error && (
        <p id={dictationErrorId} role="alert" data-rev-dictation-error=""
          className="m-0 flex items-start gap-1.5 px-5 pb-1 text-[0.74rem] leading-snug"
          style={{ color: isDark ? "#fca5a5" : "#b91c1c" }}>
          <AlertCircle size={13} className="mt-[2px] shrink-0" aria-hidden="true" />
          {DICTATION_ERROR_MESSAGES[dictation.error]}
        </p>
      )}
      {dictation.polishing && !dictating && (
        <p data-rev-dictation-polishing="" className="m-0 flex items-center gap-1.5 px-5 pb-1 text-[0.72rem]" style={{ color: t2 }}>
          <span aria-hidden="true" className="rv-rec-dot h-1.5 w-1.5 rounded-full" style={{ background: isDark ? "#B4A8FF" : "#2B13CF" }} />
          Adding punctuation…
        </p>
      )}
      <span className="sr-only" role="status">{dictation.listening ? "Listening. Your words appear in the message field." : dictation.polishing ? "Adding punctuation." : ""}</span>
      {dictating ? (
        <RevDictationBar startedAt={dictation.startedAt} stream={dictation.stream}
          activityRef={dictation.activityRef} starting={dictation.starting}
          onCancel={abandonDictation} onDone={finishDictation} isDark={isDark} t2={t2} />
      ) : (
      <div className="flex items-center justify-between px-2.5 pb-2.5">
        <AttachMenu onFile={onFile} t1={t1} />
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {dictation.supported ? (
            <button type="button" onClick={startDictation} disabled={voiceBlocked}
              aria-label="Start voice input" title="Voice input"
              className="h-11 w-11 flex items-center justify-center rounded-full transition-colors hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6F66FF]"
              style={{ color: t1 }}>
              <Mic size={17} />
            </button>
          ) : (
            // Unsupported browsers (e.g. Firefox): keep the control discoverable
            // and explain why on click instead of a silent disabled icon.
            <button type="button" onClick={() => void dictation.start()} aria-disabled="true"
              aria-label="Voice input isn't supported in this browser" title="Voice input isn't supported in this browser"
              className="h-11 w-11 flex items-center justify-center rounded-full opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6F66FF]"
              style={{ color: t2 }}>
              <Mic size={17} />
            </button>
          )}
          {/* Live voice call (ChatGPT Voice): talk with Rev, hands free. */}
          {onCall && (callSupported ? (
            <button type="button" onClick={onCall} disabled={Boolean(disabled) || thinking}
              onPointerEnter={prewarmRevOrb} onFocus={prewarmRevOrb} onTouchStart={prewarmRevOrb}
              aria-label="Start a voice call with Rev" title="Voice call"
              className="h-11 w-11 flex items-center justify-center rounded-full transition-colors hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6F66FF]"
              style={{ color: t1 }}>
              <AudioLines size={18} />
            </button>
          ) : (
            <button type="button" onClick={onCall} aria-disabled="true"
              aria-label="Voice calls aren't supported in this browser" title="Voice calls aren't supported in this browser"
              className="h-11 w-11 flex items-center justify-center rounded-full opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6F66FF]"
              style={{ color: t2 }}>
              <AudioLines size={18} />
            </button>
          ))}
          {thinking && onStop ? (
            <motion.button whileHover={{ scale: 1.06 }} whileTap={{ scale: 0.9 }}
              onClick={onStop} aria-label="Stop generating" title="Stop generating"
              className="w-11 h-11 rounded-full flex items-center justify-center transition-all ml-1"
              style={{ background: isDark ? "#F2F4F7" : "#101828", color: isDark ? "#101828" : "#fff" }}>
              <Square size={12} fill="currentColor" />
            </motion.button>
          ) : (
            <motion.button whileHover={{ scale: 1.06 }} whileTap={{ scale: 0.9 }}
              onClick={onSend} disabled={!value.trim() || thinking || disabled || sendDisabled}
              aria-label="Send message" title="Send message"
              className="h-11 w-11 rounded-full flex items-center justify-center transition-all ml-1"
              style={{ background: value.trim() && !thinking ? "#1F06AC" : (isDark ? "rgba(255,255,255,0.08)" : "#EEF0F4"),
                color: value.trim() && !thinking ? "white" : t2,
                boxShadow: value.trim() && !thinking ? "0 6px 16px -6px rgba(31,6,172,0.55)" : "none" }}>
              <ArrowUp size={18} strokeWidth={2.2} />
            </motion.button>
          )}
        </div>
      </div>
      )}
    </div>
  );
}

// ── Conversation history item ─────────────────────────────────────────────────

function HistoryStatus({ loading, error, count, query, onRetry, color }: {
  loading: boolean; error: string | null; count: number; query: string;
  onRetry: () => void; color: string;
}) {
  return <>
    {!loading && !error && count > 0 && <p role="status" className="sr-only">{count} conversations loaded{query.trim() ? ` for ${query.trim()}` : ""}.</p>}
    {loading && <p role="status" className="px-3 py-6 text-center text-[13px]" style={{ color }}>Loading conversation history…</p>}
    {error && <div role="alert" className="px-3 py-6 text-center text-[13px]" style={{ color }}>
      <p>{error}</p>
      <button onClick={onRetry} disabled={loading} aria-label="Retry conversation history"
        className="mt-3 inline-flex min-h-10 items-center rounded-full border border-current px-4 text-[13px] font-semibold">Retry</button>
    </div>}
    {(loading || error) && count > 0 && <p className="px-3 pb-2 text-xs" style={{ color }}>Showing previously loaded conversations.</p>}
    {!loading && !error && count === 0 && <p role="status" className="px-3 py-10 text-center text-[13px]" style={{ color }}>
      {query.trim() ? "No conversations match this search." : "No conversations yet."}
    </p>}
  </>;
}

// Drawer palette: the landing and auth system (auth-theme.css). Light is the
// warm #FBFAF8 canvas, ink #0C0A1D type and #E8E6E1 hairlines; dark is the
// same system on the ink canvas. Exposed as CSS variables so hover and focus
// states can use them from Tailwind classes.
function historyPalette(isDark: boolean): React.CSSProperties {
  const tokens = isDark ? {
    bg: "#000000", surface: "#0D0D0D", hover: "#161616", border: "#262626", strong: "#3A3A3A",
    text: "#F5F5F5", soft: "#D4D4D4", muted: "#A3A3A3", faint: "#8A8A8A",
    wash: "#16142B", accent: "#B9B3FF", ring: "rgba(142,135,255,0.3)", focus: "#8E87FF",
    btnBg: "#FFFFFF", btnText: "#0C0A1D", btnHover: "#EEEBFF", chip: "rgba(12,10,29,0.08)",
    shadow: "0 1px 0 rgba(255,255,255,0.03) inset, 0 12px 24px -18px rgba(0,0,0,0.8)",
  } : {
    bg: "#FBFAF8", surface: "#FFFFFF", hover: "#F1EFEA", border: "#E8E6E1", strong: "#D6D3CC",
    text: "#0C0A1D", soft: "#3F3D4E", muted: "#5E5C6B", faint: "#6B6977",
    wash: "#EEEBFF", accent: "#2B13CF", ring: "rgba(43,19,207,0.18)", focus: "#2B13CF",
    btnBg: "#0C0A1D", btnText: "#FFFFFF", btnHover: "#1F06AC", chip: "rgba(255,255,255,0.16)",
    shadow: "0 1px 2px rgba(12,10,29,0.04), 0 12px 24px -18px rgba(12,10,29,0.28)",
  };
  return Object.fromEntries(Object.entries(tokens).map(([key, value]) => [`--h-${key}`, value])) as React.CSSProperties;
}

// The conversation-history list, rendered only inside the modal drawer that
// the header's History button opens. One surface: theme-driven colours from
// the landing/auth palette, recency groups, and inline row actions whose own
// element is the focus-return target for the nested rename/delete dialog.
function ConversationHistoryList({
  conversations, activeId, loading, error, onRetry, query, onQuery, onNew, onSelect,
  onRename, onDelete, pagination, isDark, onClose,
}: {
  conversations: Conversation[]; activeId: string | null; loading: boolean;
  error: string | null; onRetry: () => void;
  query: string; onQuery: (value: string) => void;
  onNew: () => void; onSelect: (id: string) => void;
  // A row action passes the element that opened it, so focus can return there
  // once the nested rename/delete dialog closes.
  onRename: (id: string, trigger: HTMLButtonElement | null) => void;
  onDelete: (id: string, trigger: HTMLButtonElement | null) => void;
  isDark: boolean;
  pagination?: React.ReactNode;
  onClose?: () => void;
}) {
  const groups = useMemo(() => {
    const ordered: { label: string; items: Conversation[] }[] = [];
    for (const conversation of conversations) {
      const label = historyGroupLabel(conversation.last_activity_at);
      const group = ordered.find(entry => entry.label === label);
      if (group) group.items.push(conversation); else ordered.push({ label, items: [conversation] });
    }
    return ordered;
  }, [conversations]);
  const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--h-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--h-bg)]";
  return (
    <div data-rev-history="" className="rev-history flex h-full w-full min-w-0 flex-col"
      style={{ ...historyPalette(isDark), background: "var(--h-bg)", color: "var(--h-text)" }}>
      <div className="flex items-start justify-between gap-3 px-5 pb-4 pt-5">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1.5 rounded-full border py-1 pl-1 pr-2.5 text-[11.5px] font-semibold"
            style={{ borderColor: "var(--h-border)", background: "var(--h-surface)", color: "var(--h-soft)" }}>
            <RevOrb size={18} />Rev Intelligence
          </span>
          <h2 className="display-black mt-3 text-[1.45rem] leading-[1.1]" style={{ color: "var(--h-text)", margin: "12px 0 0" }}>Conversations</h2>
          <p className="mt-1 text-[13px]" style={{ color: "var(--h-muted)", margin: "4px 0 0" }}>Read-only workspace</p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close conversation history"
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-colors duration-200 hover:border-[var(--h-text)] ${focusRing}`}
            style={{ borderColor: "var(--h-border)", background: "var(--h-surface)", color: "var(--h-text)" }}>
            <X size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="px-5 pb-3">
        <button onClick={onNew}
          className={`rev-history-cta group relative isolate flex min-h-12 w-full items-center justify-between gap-3 overflow-hidden rounded-full pl-5 pr-[7px] text-[14.5px] font-semibold tracking-[-0.005em] transition-[background-color,box-shadow,transform] duration-200 hover:bg-[var(--h-btnHover)] active:scale-[0.985] motion-reduce:transition-none ${focusRing}`}
          style={{ background: "var(--h-btnBg)", color: "var(--h-btnText)" }}>
          New conversation
          <span aria-hidden="true" className="grid h-9 w-9 place-items-center rounded-full transition-transform duration-300 group-hover:rotate-90 motion-reduce:transition-none"
            style={{ background: "var(--h-chip)" }}>
            <Plus size={16} strokeWidth={2.2} />
          </span>
        </button>
      </div>

      <div className="px-5 pb-3">
        <div className="flex h-11 items-center gap-2 rounded-full border px-4 transition-[border-color,box-shadow] duration-200 focus-within:border-[var(--h-text)] focus-within:shadow-[0_0_0_4px_var(--h-ring)]"
          style={{ background: "var(--h-surface)", borderColor: "var(--h-border)" }}>
          <Search size={15} aria-hidden="true" style={{ color: "var(--h-faint)" }} />
          <input value={query} onChange={event => onQuery(event.target.value)}
            placeholder="Search conversations" aria-label="Search conversations"
            className="w-full min-w-0 bg-transparent text-[13.5px] outline-none placeholder:text-[var(--h-faint)]" style={{ color: "var(--h-text)" }} />
          {query && <button onClick={() => onQuery("")} aria-label="Clear search"
            className={`-mr-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${focusRing}`} style={{ color: "var(--h-muted)" }}>
            <X size={14} aria-hidden="true" />
          </button>}
        </div>
      </div>

      <div aria-busy={loading} className="flex-1 overflow-y-auto px-3 pb-3 [scrollbar-width:thin]">
        <HistoryStatus loading={loading} error={error} count={conversations.length} query={query}
          onRetry={onRetry} color={isDark ? "#A3A3A3" : "#5E5C6B"} />
        {groups.map((group, index) => (
          <section key={group.label} aria-label={group.label} className={index === 0 ? "pt-1" : "pt-4"}>
            <h3 className="px-3 pb-1 pt-1 text-[13px] font-medium" style={{ color: "var(--h-muted)", margin: 0 }}>{group.label}</h3>
            <ul className="m-0 flex list-none flex-col gap-px p-0">
              {group.items.map((conversation) => {
                const active = activeId === conversation.id;
                return (
                  <li key={conversation.id} className="rev-history-row group relative">
                    <button aria-current={active ? "page" : undefined} onClick={() => onSelect(conversation.id)}
                      className={`rev-history-link flex min-h-9 w-full items-center rounded-xl border py-1.5 pl-3 text-left transition-[background-color,border-color] duration-150 motion-reduce:transition-none ${active ? "" : "hover:bg-[var(--h-hover)]"} ${focusRing}`}
                      style={{
                        background: active ? "var(--h-surface)" : "transparent",
                        borderColor: active ? "var(--h-border)" : "transparent",
                        boxShadow: active ? "var(--h-shadow)" : "none",
                      }}>
                      <span className="flex min-w-0 items-center gap-2">
                        {active && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--h-accent)" }} />}
                        <span className="block truncate text-[14px] tracking-[-0.005em]"
                          style={{ color: active ? "var(--h-text)" : "var(--h-soft)", fontWeight: active ? 600 : 450 }}>
                          {conversation.title || "Untitled conversation"}
                        </span>
                      </span>
                    </button>
                    <div className="rev-history-actions absolute right-1 top-1/2 flex -translate-y-1/2 gap-0.5">
                      <button onClick={event => onRename(conversation.id, event.currentTarget)} aria-label="Rename conversation"
                        className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors duration-150 hover:bg-[var(--h-wash)] hover:text-[var(--h-accent)] ${focusRing}`}
                        style={{ color: "var(--h-muted)" }}>
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <button onClick={event => onDelete(conversation.id, event.currentTarget)} aria-label="Delete conversation"
                        className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors duration-150 hover:bg-[var(--h-wash)] hover:text-[var(--h-accent)] ${focusRing}`}
                        style={{ color: "var(--h-muted)" }}>
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {pagination}
      </div>

      <div className="px-4 pb-4 pt-2">
        <div className="flex gap-2.5 rounded-2xl px-3.5 py-3" style={{ background: isDark ? "#0D0D0D" : "#F4F2EE" }}>
          <ShieldCheck size={15} aria-hidden="true" className="mt-0.5 shrink-0" style={{ color: "var(--h-accent)" }} />
          <p className="m-0 text-[12px] leading-relaxed" style={{ color: "var(--h-muted)" }}>
            Rev observes and explains your store. It cannot change prices, orders, discounts, themes or settings, and it never sends campaigns.
          </p>
        </div>
      </div>
    </div>
  );
}

// ── Investigation header ────────────────────────────────────────────────────
// Phase 5E: one header for every Rev screen: the context badge, the conversation title and conversation
// controls, plus the finding under investigation when one is attached. The
// badge is derived from real state only: "Finding context" when a finding is
// attached, "General" otherwise, with an "Investigating…" status only while
// a turn is actually running store checks (it has investigation steps). A
// greeting or casual exchange runs no checks, so it shows no status. No
// invented statuses, no invented severity: unknown severities render as
// neutral raw text. The title types in when it changes (RevAnimatedTitle).

const KNOWN_SEVERITIES = ["critical", "high", "medium", "low"] as const;

function InvestigationHeader({
  contextual, investigating, title, findingId, findingContext, findingLoading,
  findingError, onNewChat, onRetryFinding, isDark, card, border, t1, t2, historyToggle,
}: {
  contextual: boolean; investigating: boolean; title: string;
  findingId: string | null; findingContext: FindingContext | null;
  findingLoading: boolean; findingError: string | null;
  onNewChat: () => void; onRetryFinding: () => void;
  isDark: boolean; card: string; border: string; t1: string; t2: string;
  historyToggle?: React.ReactNode;
}) {
  const severity = typeof findingContext?.severity === "string" && findingContext.severity.trim()
    ? findingContext.severity : null;
  const knownSeverity = severity && (KNOWN_SEVERITIES as readonly string[]).includes(severity)
    ? severity as "critical" | "high" | "medium" | "low" : null;
  const severityMeta = knownSeverity ? getSeverityMeta(knownSeverity) : null;
  const categoryRaw = typeof findingContext?.findingType === "string" && findingContext.findingType.trim()
    ? formatSourceLabel(findingContext.findingType) : null;
  const categoryLabel = categoryRaw ? categoryRaw.charAt(0).toUpperCase() + categoryRaw.slice(1) : null;
  return (
    <header className="shrink-0 border-b px-4 py-3" style={{ background: card, borderColor: border }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="inline-flex items-center rounded-full px-2.5 py-1 text-[0.65rem] font-bold"
          style={contextual
            ? { color: isDark ? "#b4a8ff" : "#1F06AC", background: isDark ? "rgba(31,6,172,0.25)" : "rgba(31,6,172,0.08)" }
            : { color: t2, background: isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)" }}>
          {contextual ? "Finding context" : "General"}
        </span>
        {investigating && (
          <span role="status" className="inline-flex items-center gap-1.5 text-xs font-semibold"
            style={{ color: isDark ? "#b4a8ff" : "#1F06AC" }}>
            <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full animate-pulse"
              style={{ background: isDark ? "#b4a8ff" : "#1F06AC" }} />
            Investigating…
          </span>
        )}
        <RevAnimatedTitle text={title} className="flex-1 text-sm font-semibold" style={{ color: t1 }} />
        <div className="flex items-center gap-2">
          <button onClick={onNewChat} aria-label="Start a new conversation"
            className={`rev-pill-btn inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-[13px] font-semibold transition-colors duration-200 ${isDark ? "hover:border-[#B4ABFF]" : "hover:border-[#0C0A1D]"}`}
            style={{ borderColor: border, color: t1, background: isDark ? "#0D0D0D" : "#FFFFFF" }}>
            <Plus size={14} aria-hidden="true" />New chat
          </button>
          {historyToggle}
        </div>
      </div>
      {(findingId !== null || findingContext) && (
        <section aria-label="Finding context"
          className="mt-3 max-h-[28dvh] overflow-y-auto rounded-xl border px-4 py-3"
          style={{ borderColor: border, color: t1 }}>
          {findingLoading && <p role="status" className="text-sm" style={{ color: t2 }}>Loading finding details…</p>}
          {findingContext && <>
            <p className="mb-1 text-xs font-semibold" style={{ color: t2 }}>Finding to investigate</p>
            <h2 className="text-sm font-semibold">{findingContext.title}</h2>
            {(severityMeta || severity || categoryLabel) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {severityMeta ? (
                  <span aria-label={`Severity: ${severityMeta.label}`}
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[0.65rem] font-bold"
                    style={{ color: severityMeta.base, background: severityMeta.softBg, borderColor: severityMeta.border }}>
                    {severityMeta.label}
                  </span>
                ) : severity ? (
                  <span aria-label={`Severity: ${severity}`}
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[0.65rem] font-bold"
                    style={{ color: t2, borderColor: border }}>
                    {severity}
                  </span>
                ) : null}
                {categoryLabel && (
                  <span aria-label={`Finding category: ${categoryLabel}`}
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[0.65rem] font-bold"
                    style={{ color: t2, borderColor: border }}>
                    {categoryLabel}
                  </span>
                )}
              </div>
            )}
            {findingContext.description && <p className="mt-1 line-clamp-2 text-xs" style={{ color: t2 }}>{findingContext.description}</p>}
            {(findingContext.confidence || findingContext.reportingPeriod) && <p className="mt-1 text-xs" style={{ color: t2 }}>
              {findingContext.confidence ? `${findingContext.confidence.replaceAll("_", " ")} confidence` : "Confidence unavailable"}
              {findingContext.reportingPeriod?.start && findingContext.reportingPeriod?.end ? ` · ${findingContext.reportingPeriod.start} to ${findingContext.reportingPeriod.end} (${findingContext.reportingPeriod.timezone})` : " · Reporting period unavailable"}
            </p>}
            {findingContext.limitations?.[0] && <p className="mt-1 text-xs" style={{ color: t2 }}>Limit: {findingContext.limitations[0]}</p>}
            {(findingContext.currentValidity !== "current_evidence_verified" && findingContext.currentValidity !== "recorded_source_verified" || ["resolved", "dismissed", "cleared", "invalidated", "superseded"].includes(findingContext.lifecycleState || "")) &&
              <p role="status" className="mt-2 rounded-lg border px-2 py-1 text-xs" style={{ borderColor: border, color: t2 }}>
                {findingContext.lifecycleState === "resolved" ? "Resolved finding — historical context, not a current priority." :
                  findingContext.lifecycleState === "dismissed" ? "Dismissed finding — historical context, not a current priority." :
                  findingContext.lifecycleState === "cleared" ? "Cleared finding — the latest synced data no longer shows this condition. Kept as history, not a current priority." :
                  "Stale or historical finding — Rev will revalidate it before offering current advice."}
              </p>}
            {!findingError && <p className="mt-2 text-xs" style={{ color: t2 }}>Rev will verify this finding against your workspace records when you send. You can edit the question first.</p>}
            {!findingError && (
              <button onClick={onNewChat}
                aria-label="Start a separate conversation without inheriting this finding"
                className="mt-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors hover:opacity-80"
                style={{ borderColor: border, color: t1 }}>
                Start a separate conversation
              </button>
            )}
          </>}
          {findingError && <div role="alert" className="text-sm">
            <p>{findingError}</p>
            <button onClick={onRetryFinding} className="mt-2 rounded-lg border px-3 py-2 text-xs font-semibold"
              style={{ borderColor: border }} aria-label="Retry finding">Retry finding</button>
          </div>}
        </section>
      )}
    </header>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

const REV_AUTH_DRAFT_KEY = "rev:authorization-draft";

export default function RevIntell() {
  const { user } = useAuth();
  const theme = useThemeStore((s) => s.theme);
  const isDark = theme === "dark";
  const firstName = user?.full_name?.split(" ")[0] ?? "there";

  // URL is the source of truth for the active conversation
  const { conversationId: urlConvId } = useParams<{ conversationId?: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const findingId = searchParams.get("finding");
  const returnHint = searchParams.get("return_to");
  // Conversation history is the top-right drawer at every width; there is no
  // persistent side rail.

  const [conversations,  setConversations]  = useState<Conversation[]>([]);
  const [activeId,       setActiveId]       = useState<string | null>(urlConvId || null);
  const [messages,       setMessages]       = useState<Message[]>([]);
  const [input,          setInput]          = useState("");
  const [findingContext, setFindingContext] = useState<FindingContext | null>(null);
  const [findingLoading, setFindingLoading] = useState(false);
  const [findingError, setFindingError] = useState<string | null>(null);
  const [findingRetryDraft, setFindingRetryDraft] = useState<{
    messageId: string; recoverInPlace: boolean; requiresImage: boolean;
    attachmentUnknown: boolean; persistenceUnknown: boolean;
  } | null>(null);

  const [thinking,       setThinking]       = useState(false);
  // ChatGPT-style naming: a new conversation shows "New conversation" while
  // its title is generated after the first answer, then the title types in.
  // Generated titles are kept here so a history reload that raced the
  // generation cannot put the draft title back.
  const [namingId,       setNamingId]       = useState<string | null>(null);
  const [titleOverrides, setTitleOverrides] = useState<Record<string, string>>({});
  const titleOverridesRef = useRef<Record<string, string>>({});
  const [menuOpen,       setMenuOpen]       = useState(false);
  const [copied,         setCopied]         = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError,   setHistoryError]   = useState<string | null>(null);
  const [historyMore, setHistoryMore] = useState(false);
  const [historyMoreLoading, setHistoryMoreLoading] = useState(false);
  const [historyMoreError, setHistoryMoreError] = useState<string | null>(null);
  const historyOffset = useRef(0);
  const historyPagePending = useRef(false);
  const [messagesMore, setMessagesMore] = useState(false);
  const [messagesMoreLoading, setMessagesMoreLoading] = useState(false);
  const [messagesMoreError, setMessagesMoreError] = useState<string | null>(null);
  const messagesOldestSeq = useRef<number | null>(null);
  const messagesPagePending = useRef(false);
  const reducedMotion = useReducedMotion();
  const [convLoading,    setConvLoading]    = useState(false);
  const [convError,      setConvError]      = useState<string | null>(null);
  const [convNotFound,   setConvNotFound]   = useState(false);
  const [imageAttachment, setImageAttachment] = useState<{
    base64: string; mediaType: string; preview: string; name: string;
  } | null>(null);
  const [renameModalId,  setRenameModalId]  = useState<string | null>(null);
  const [renameValue,    setRenameValue]    = useState("");
  const [renameStatus, setRenameStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deletingConvId, setDeletingConvId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [evidenceFor, setEvidenceFor] = useState<string | null>(null);
  const [focusedEvidenceId, setFocusedEvidenceId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [storeContext, setStoreContext] = useState<StoreContext>(UNKNOWN_STORE);
  const [authorizationStarting, setAuthorizationStarting] = useState(false);
  const [authorizationError, setAuthorizationError] = useState<string | null>(null);
  const [authorizationNotice, setAuthorizationNotice] = useState<string | null>(null);
  // One canonical live region for dynamic conversation events (Task 224 §8). It is
  // always mounted (present before it is spoken) and holds a single message, so
  // announcements are never duplicated across components. Errors are already
  // announced assertively by their visible role="alert" bubble, so this region
  // carries only the non-error transitions (polite) and urgent session failures.
  const [announcement, setAnnouncement] = useState<{ text: string; assertive: boolean } | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const abortRef  = useRef<AbortController | null>(null);
  const inputRef  = useRef<HTMLTextAreaElement>(null);
  const historyRequestRef = useRef(0);
  const conversationRequestRef = useRef(0);
  const storeRequestRef = useRef(0);
  const turnRequestRef = useRef(0);
  const turnPendingRef = useRef(false);
  const draftSubmissionRef = useRef<{
    id: string; message: string; conversationId: string | null; findingId?: string;
  } | null>(null);
  const searchQueryRef = useRef("");
  const findingRequestRef = useRef(0);
  const inputEditedRef = useRef(false);
  const dialogReturnRef = useRef<HTMLElement | null>(null);
  const copyRequestRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set right before we navigate() to a conversation we just created ourselves,
  // so the URL-sync effect below doesn't redundantly re-fetch and clobber the
  // (already correct) optimistic messages with a fresh server round trip.
  const justCreatedIdRef = useRef<string | null>(null);
  // The last conversation a turn created (kept after the adoption effect
  // consumes justCreatedIdRef): a live call survives its own new thread.
  const turnCreatedIdRef = useRef<string | null>(null);
  const justCreatedFindingRef = useRef<string | null>(null);
  // REV-RESUME-001 gates: an explicit "New conversation" choice opts the bare
  // route out of continuity until the next send/selection; the resumed flag
  // keeps one mount to a single continuity redirect.
  const newChatIntentRef = useRef(false);
  const resumedBareRouteRef = useRef(false);
  // A prior transport-level conversation failure that is awaiting recovery; the
  // next successful load announces "Connection restored." (never for 404/403,
  // which are permanent, not a dropped connection).
  const convRecoverRef = useRef(false);

  const announce = useCallback((text: string, assertive = false) => {
    setAnnouncement({ text, assertive });
  }, []);

  const loadFinding = useCallback(async (id: string) => {
    const request = ++findingRequestRef.current;
    setFindingContext(null);
    setFindingError(null);
    if (!id) {
      setFindingLoading(false);
      setFindingError(cleanError("INVALID_FINDING_ID"));
      return;
    }
    setFindingLoading(true);
    try {
      const result = await api.get<{ success: boolean; data: { finding: FindingDetails; priority_finding?: PriorityFindingDetails } }>(`/rev/findings/${encodeURIComponent(id)}`);
      if (request !== findingRequestRef.current) return;
      const finding = result.data.data?.finding;
      const priority = result.data.data?.priority_finding;
      if (!result.data.success || !finding || typeof finding.id !== "string" || finding.id.toLowerCase() !== id.toLowerCase() || typeof finding.title !== "string" || !finding.title.trim()) {
        throw new Error("Finding details are unavailable.");
      }
      setFindingContext({ id, title: finding.title, description: typeof finding.description === "string" ? finding.description : "",
        lifecycleState: typeof finding.status === "string" ? finding.status : undefined,
        severity: typeof finding.severity === "string" ? finding.severity : undefined,
        findingType: typeof finding.type === "string" ? finding.type : undefined,
        currentValidity: typeof finding.current_validity === "string" ? finding.current_validity : finding.evidence?.verified === true ? "recorded_source_verified" : "evidence_unverified",
        evidenceQuality: priority?.confidence?.classification,
        reportingPeriod: priority?.reporting_period || null,
        confidence: priority?.confidence?.classification,
        limitations: Array.isArray(priority?.limitations) ? priority.limitations : [],
        evidenceReferences: Array.isArray(priority?.evidence?.references) ? priority.evidence.references.map((ref) => ref.id).filter((ref: unknown) => typeof ref === "string") : [],
      });
      if (!inputEditedRef.current) setInput(`Help me investigate this finding: ${finding.title}. Explain the observed change, limitations and supported next steps.`);
      // Contextual handoff (Task 224 §4/§8): tell the merchant what is being
      // investigated so the first response has a known subject.
      announce(`Investigating: ${finding.title}.`);
    } catch (error) {
      if (request !== findingRequestRef.current) return;
      const code = responseErrorCode(error) || (error instanceof ApiError && [403, 404].includes(error.status) ? "FINDING_NOT_FOUND" : undefined);
      setFindingError(code && FINDING_ERRORS.includes(code) ? cleanError(code) : "Finding details could not be loaded. Please try again.");
    } finally {
      if (request === findingRequestRef.current) setFindingLoading(false);
    }
  }, []);

  // Scroll discipline: follow the stream only while the merchant is pinned to
  // the bottom. Reading an older answer must not be hijacked by new frames.
  // Scrolling away reveals a "Back to latest" pill (ChatGPT-UI study §6):
  // leaving the stream is free, rejoining it is one click.
  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const handleScrollBoxScroll = () => {
    const box = scrollBoxRef.current;
    if (!box) return;
    const distance = box.scrollHeight - box.scrollTop - box.clientHeight;
    pinnedRef.current = distance < 80;
    // Hysteresis: the pill appears past 160px and the pinned auto-follow
    // resumes under 80px, so a small overscroll never flickers the pill.
    setShowJumpToLatest(prev => (prev ? distance > 80 : distance > 160));
  };
  const jumpToLatest = useCallback(() => {
    pinnedRef.current = true;
    setShowJumpToLatest(false);
    bottomRef.current?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth" });
  }, [reducedMotion]);
  useEffect(() => {
    if (!messagesPagePending.current && pinnedRef.current) bottomRef.current?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth" });
  }, [messages, thinking, reducedMotion]);

  // ── Load store context ────────────────────────────────────────────────────
  // The registered backend route is /stores (plural). A failed request is
  // deliberately represented as unverifiable, never as a disconnected store.
  const loadStoreContext = useCallback(async () => {
    const request = ++storeRequestRef.current;
    try {
      const res = await api.get<StoreListResponse>("/stores");
      if (request !== storeRequestRef.current) return;
      setStoreContext(storeContextFromResponse(res.data));
    } catch {
      if (request === storeRequestRef.current) setStoreContext({ ...UNKNOWN_STORE, loaded: true, loadError: true });
    }
  }, []);

  useEffect(() => {
    setStoreContext(UNKNOWN_STORE);
    void loadStoreContext();
    return () => { storeRequestRef.current += 1; };
  }, [loadStoreContext]);

  // Permission requests go through the backend permission manager, which asks
  // Shopify only for scopes not already granted and returns here afterwards.
  // The merchant's unsent draft survives the round trip.
  const requestCapabilities = useCallback(async (capabilities: string[]) => {
    if (!storeContext.storeId || !storeContext.shopDomain || capabilities.length === 0) return;
    setAuthorizationStarting(true);
    setAuthorizationError(null);
    try {
      const result = await startCapabilityAuthorization({
        storeId: storeContext.storeId,
        shopDomain: storeContext.shopDomain,
        capabilities,
        trigger: "merchant",
        resume: { surface: "rev", conversationId: urlConvId ?? null },
      });
      if (result.kind === "redirect") {
        try { if (input.trim()) sessionStorage.setItem(REV_AUTH_DRAFT_KEY, input.slice(0, 4000)); } catch { /* storage unavailable */ }
        window.location.assign(result.url);
        return;
      }
      // Nothing to request: already granted, or Shopify does not offer it.
      setAuthorizationError(result.refused.length
        ? result.refused.map(item => item.explanation || `${capabilityLabel(item.capability)} is not available for this store.`).join(" ")
        : null);
      void loadStoreContext();
    } catch (error) {
      setAuthorizationError(error instanceof ApiError && error.message ? error.message : "Shopify approval could not be started. Please try again.");
    } finally {
      setAuthorizationStarting(false);
    }
  }, [storeContext.storeId, storeContext.shopDomain, urlConvId, input, loadStoreContext]);

  // Returning from Shopify approval: confirm what was granted, restore the
  // draft, and refresh the shared data state. Retrieval of the newly
  // authorized data was already started server-side; Rev discloses progress
  // in its answers, so nothing is claimed here beyond what the callback said.
  useEffect(() => {
    const outcome = searchParams.get("authorization");
    if (!outcome || !["approved", "partially_granted"].includes(outcome)) return;
    const granted = (searchParams.get("capabilities") || "").split(",").map(item => item.trim()).filter(Boolean);
    setAuthorizationNotice(granted.length
      ? `Access approved for ${granted.map(capabilityLabel).join(", ")}. Revluma is retrieving that data now${outcome === "partially_granted" ? "; some requested access was not granted" : ""}.`
      : "Shopify approval completed.");
    try {
      const draft = sessionStorage.getItem(REV_AUTH_DRAFT_KEY);
      if (draft) { setInput(draft); sessionStorage.removeItem(REV_AUTH_DRAFT_KEY); }
    } catch { /* storage unavailable */ }
    void loadStoreContext();
    const next = new URLSearchParams(searchParams);
    for (const key of ["authorization", "capabilities", "authorization_request", "shopify", "shop"]) next.delete(key);
    navigate({ search: next.toString() ? `?${next.toString()}` : "" }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // ── Load conversations list ───────────────────────────────────────────────
  const loadConversations = useCallback(async (searchText = searchQueryRef.current, append = false) => {
    const query = searchText.trim().slice(0, 80);
    if (query !== searchQueryRef.current.trim().slice(0, 80) || (append && historyPagePending.current)) return;
    const request = ++historyRequestRef.current;
    historyPagePending.current = true;
    const offset = append ? historyOffset.current : 0;
    if (append) {
      setHistoryMoreLoading(true);
      setHistoryMoreError(null);
    } else {
      setHistoryLoading(true);
      setHistoryError(null);
      setHistoryMore(false);
      setHistoryMoreLoading(false);
      setHistoryMoreError(null);
    }
    try {
      const res = await api.get<{ success: boolean; data: Conversation[] }>(
        `/rev/conversations${append ? `?limit=${HISTORY_PAGE_SIZE}&offset=${offset}${query ? `&q=${encodeURIComponent(query)}` : ""}` : query ? `?q=${encodeURIComponent(query)}` : ""}`,
      );
      if (request !== historyRequestRef.current) return;
      if (res.data.success !== true || !Array.isArray(res.data.data)) throw new Error('Invalid conversation history response.');
      const page = res.data.data;
      historyOffset.current = offset + page.length;
      setHistoryMore(page.length === HISTORY_PAGE_SIZE);
      const named = page.map(item => titleOverridesRef.current[item.id] ? { ...item, title: titleOverridesRef.current[item.id] } : item);
      setConversations(previous => [...new Map([...(append ? previous : []), ...named].map(item => [item.id, item])).values()]);
    } catch {
      if (request === historyRequestRef.current) {
        if (append) setHistoryMoreError("More conversations could not be loaded. Please try again.");
        else setHistoryError("Conversation history is unavailable. Please try again.");
      }
    } finally {
      if (request === historyRequestRef.current) {
        historyPagePending.current = false;
        setHistoryLoading(false);
        setHistoryMoreLoading(false);
      }
    }
  }, []);

  // ── Load specific conversation ────────────────────────────────────────────
  const loadConversation = useCallback(async (convId: string, append = false) => {
    if (append && messagesPagePending.current) return;
    // Older pages are addressed by the oldest loaded sequence. Without a
    // known cursor there is nothing honest to ask for, so paging stops.
    if (append && typeof messagesOldestSeq.current !== "number") {
      setMessagesMore(false);
      return;
    }
    const request = ++conversationRequestRef.current;
    messagesPagePending.current = true;
    const before = append ? messagesOldestSeq.current : null;
    if (append) {
      setMessagesMoreLoading(true);
      setMessagesMoreError(null);
    } else {
      setConvNotFound(false);
      setConvError(null);
      setConvLoading(true);
      setMessagesMore(false);
      setMessagesMoreError(null);
      announce("Loading conversation.");
    }

    try {
      const res = await api.get<{
        success: boolean;
        data: {
          messages: PersistedConversationMessage[];
        };
      }>(`/rev/conversation/${encodeURIComponent(convId)}${before !== null ? `?limit=${MESSAGE_PAGE_SIZE}&before=${before}` : ""}`);

      if (request !== conversationRequestRef.current) return;
      const msgs = res.data.data?.messages;
      if (res.data.success !== true || !Array.isArray(msgs)) throw new Error('Invalid conversation response.');

      const parsed: Message[] = msgs.map((m) => {
        // A spoken line saved from a voice call reads back as the call's
        // transcript (with its interruption), exactly as it was shown live.
        const spoken = savedTranscriptEntry(m);
        if (spoken) {
          return {
            id: m.id,
            role: m.role === "user" ? "user" : "rev",
            content: spoken.text,
            timestamp: new Date(m.created_at),
            persistence: "persisted",
            sequence: typeof m.sequence_number === "number" ? m.sequence_number : undefined,
            transcript: spoken,
          };
        }
        let content: string | RevResponse = "";
        const payload = m.role === "rev" ? normaliseRevAnswer(m.content) : undefined;
        const raw = m.content;
        if (payload) {
          content = payload.text;
        } else if (typeof raw === "object" && raw !== null) {
          if ("response_type" in raw) {
            content = raw as RevResponse;
          } else if ("text" in raw) {
            content = typeof (raw as { text?: unknown }).text === "string" ? (raw as { text: string }).text : "";
          } else if ("situation" in raw) {
            content = { response_type: "analysis", ...raw } as RevResponse;
          } else {
            content = JSON.stringify(raw);
          }
        } else if (typeof raw === "string") {
          try {
            const parsed2 = JSON.parse(raw);
            if ("response_type" in parsed2) { content = parsed2 as RevResponse; }
            else if ("text" in parsed2) content = parsed2.text || "";
            else content = raw;
          } catch { content = raw; }
        }
        const userContent = m.role === "user" && typeof raw === "object" && raw !== null
          ? (raw as { image_assisted?: unknown }).image_assisted : undefined;
        const persistedErrorCode = m.has_error && typeof m.error_code === "string" ? m.error_code : undefined;
        return {
          id:        m.id,
          role:      m.role as "user" | "rev",
          // Phase 5D: a reloaded failure shows its closed merchant wording
          // (never raw persisted JSON) with the same recovery decision a live
          // failure carries — no futile retry on permanent failures.
          content:   m.has_error && !payload ? cleanError(persistedErrorCode) : content,
          timestamp: new Date(m.created_at),
          hasError:  m.has_error || false,
          errorCode: persistedErrorCode,
          retryable: m.has_error ? classifyRevResponseError(persistedErrorCode).retryable : undefined,
          persistence: "persisted",
          sequence: typeof m.sequence_number === "number" ? m.sequence_number : undefined,
          imageAssisted: m.role === "user" && userContent === true ? true : undefined,
          voice: m.role === "user" && m.input_mode === "voice" ? true : undefined,
          feedback: m.feedback_rating === "up" || m.feedback_rating === "down" ? m.feedback_rating : undefined,
          // Rehydrated Rev turns stay ratable even when the persisted content
          // predates message_id in payloads: the thread row IS the message.
          payload: payload && !payload.message_id ? { ...payload, message_id: m.id } : payload,
        };
      });

      // Pages arrive ascending; an older page is prepended ahead of the
      // loaded thread. A full page means older messages may remain.
      if (parsed.length > 0 && typeof parsed[0].sequence === "number") {
        messagesOldestSeq.current = parsed[0].sequence;
      } else if (append) {
        messagesOldestSeq.current = null;
      } else {
        messagesOldestSeq.current = null;
      }
      setMessagesMore(msgs.length === MESSAGE_PAGE_SIZE && messagesOldestSeq.current !== null);
      setMessages(previous => [...new Map([...(append ? parsed : []), ...(append ? previous : parsed)].map(item => [item.id, item])).values()]);
      if (!append && !findingId) {
        // Phase 5C: the latest Rev turn that reports finding state decides.
        // A turn with an explicit null echo means the finding was deliberately
        // left behind (topic change); older echoes must not resurrect it and
        // re-attach finding_id on the next send. Payloads that predate the
        // echo carry no key and are skipped for backward compatibility.
        let persistedFinding: SelectedFindingContext | null = null;
        for (const message of [...parsed].reverse()) {
          const payload = message.payload;
          if (!payload || typeof payload !== 'object') continue;
          if (!Object.prototype.hasOwnProperty.call(payload, 'selected_finding')) continue;
          persistedFinding = payload.selected_finding || null;
          break;
        }
        setFindingContext(persistedFinding ? {
          id: persistedFinding.finding_id,
          // Phase 5E: the echo is now fully typed, so absent fields are
          // explicit. A missing title renders blank — never invented.
          title: persistedFinding.title || persistedFinding.observation?.title || "",
          description: persistedFinding.observation?.description || "",
          lifecycleState: persistedFinding.lifecycle_state,
          currentValidity: persistedFinding.current_validity,
          evidenceQuality: persistedFinding.evidence_quality,
          severity: persistedFinding.observation?.severity,
          findingType: persistedFinding.type,
        } : null);
      }
      if (!append && convRecoverRef.current) {
        convRecoverRef.current = false;
        announce("Connection restored.");
      }
    } catch (err: unknown) {
      if (request !== conversationRequestRef.current) return;
      const status = err instanceof ApiError ? err.status : undefined;
      if (append) {
        setMessagesMoreError("More messages could not be loaded. Please try again.");
      } else if (status === 404 || status === 403) {
        setConvNotFound(true);
      } else {
        // A transport-level failure (not a permanent 404/403) is a candidate for
        // a later "Connection restored." announcement.
        convRecoverRef.current = true;
        setConvError("This conversation could not be loaded. Please try again.");
      }
    } finally {
      if (request === conversationRequestRef.current) {
        messagesPagePending.current = false;
        setConvLoading(false);
        setMessagesMoreLoading(false);
      }
    }
  }, [findingId]);

  // ── URL → state sync (on mount and when URL changes) ─────────────────────
  // Run on mount (to handle refresh) and whenever the URL conversationId changes.
  // Do NOT gate on activeId — on refresh they start equal so the check would skip loading.
  const resetThread = useCallback(() => {
    copyRequestRef.current += 1;
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = null;
    setCopied(false);
    conversationRequestRef.current += 1;
    turnRequestRef.current += 1;
    turnPendingRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    justCreatedIdRef.current = null;
    justCreatedFindingRef.current = null;
    findingRequestRef.current += 1;
    inputEditedRef.current = false;
    setFindingContext(null);
    setFindingLoading(false);
    setFindingError(null);
    setFindingRetryDraft(null);
    setThinking(false);
    setConvLoading(false);
    setConvNotFound(false);
    setConvError(null);
    setMessages([]);
    messagesPagePending.current = false;
    messagesOldestSeq.current = null;
    setMessagesMore(false);
    setMessagesMoreLoading(false);
    setMessagesMoreError(null);
    setEvidenceFor(null);
    setImageAttachment(null);
    setAttachmentError(null);
    setCopyError(null);
    setInput("");
  }, []);

  useLayoutEffect(() => {
    // Any concrete conversation in the URL ends a pending new-chat intent.
    if (urlConvId) newChatIntentRef.current = false;
    // Adoption of a newly created thread keeps its optimistic turn and stream.
    if (urlConvId && justCreatedIdRef.current === urlConvId && justCreatedFindingRef.current === findingId) {
      justCreatedIdRef.current = null;
      justCreatedFindingRef.current = null;
      setActiveId(urlConvId);
      return;
    }
    resetThread();
    if (urlConvId) {
      setActiveId(urlConvId);
      void loadConversation(urlConvId);
    } else {
      setActiveId(null);
    }
    if (findingId !== null) void loadFinding(findingId);
  }, [urlConvId, findingId, resetThread, loadConversation, loadFinding]);

  // ── Landing continuity (REV-RESUME-001) ───────────────────────────────────
  // A bare route is not amnesia. Rev threads are evidence-bound business
  // investigations, so a merchant returning from Command Center — or a new
  // tab, or Back — lands in their most recent conversation instead of a blank
  // slate. The history list is already server-sorted by last_activity_at DESC,
  // so row one is the resume target. `replace` keeps the browser Back button
  // pointing at wherever they came from (no history-entry loop). Explicit
  // "New conversation" intent, finding deep links, and empty or failed
  // history all opt out; nothing is ever invented or pre-filled.
  useEffect(() => {
    if (urlConvId || findingId !== null) return;
    // History is debounced and may arrive after the merchant has already
    // started a fresh draft, attached an image, or submitted a question. An
    // automatic resume must never reset that work or abort its response.
    if (newChatIntentRef.current || resumedBareRouteRef.current
      || inputEditedRef.current || turnPendingRef.current) return;
    const target = conversations[0];
    if (!target) return;
    resumedBareRouteRef.current = true;
    navigate(revConversationRoute(target.id, null, returnHint), { replace: true });
  }, [conversations, urlConvId, findingId, navigate, returnHint]);

  useLayoutEffect(() => () => {
    copyRequestRef.current += 1;
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    historyRequestRef.current += 1;
    conversationRequestRef.current += 1;
    turnRequestRef.current += 1;
    findingRequestRef.current += 1;
    abortRef.current?.abort();
  }, []);

  const changeSearch = useCallback((value: string) => {
    searchQueryRef.current = value;
    historyRequestRef.current += 1;
    historyPagePending.current = false;
    setHistoryMore(false);
    setHistoryMoreLoading(false);
    setHistoryMoreError(null);
    setHistoryLoading(true);
    setHistoryError(null);
    setSearchQuery(value);
  }, []);

  // Sidebar search is server-side (titles and message content) and debounced.
  useEffect(() => {
    const handle = window.setTimeout(() => { void loadConversations(searchQuery); }, 250);
    return () => window.clearTimeout(handle);
  }, [searchQuery, loadConversations]);

  // The history drawer is modal: the workspace behind it cannot scroll. Escape
  // is deliberately NOT handled here — the drawer is a Radix dialog, which
  // closes only the topmost layer, so Escape inside a nested rename/delete
  // dialog closes that dialog and leaves the drawer (and the row button focus
  // must return to) mounted. A window-level Escape listener closed the drawer
  // underneath the nested dialog and destroyed that focus return.
  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [menuOpen]);

  // ── New chat ──────────────────────────────────────────────────────────────
  const newChat = useCallback(() => {
    newChatIntentRef.current = true;
    resetThread();
    setActiveId(null);
    setMenuOpen(false);
    setEvidenceFor(null);
    setInput("");
    setMessages([]);
    setConvNotFound(false);
    navigate(revConversationRoute(null, null, returnHint));
  }, [navigate, resetThread, returnHint]);

  // ── Navigate to conversation ──────────────────────────────────────────────
  const openConversation = useCallback((convId: string) => {
    resetThread();
    setMenuOpen(false);
    setEvidenceFor(null);
    navigate(revConversationRoute(convId, null, returnHint));
    if (convId === urlConvId && findingId === null) void loadConversation(convId);
    // URL change triggers the useEffect above which loads the conversation
  }, [navigate, urlConvId, findingId, resetThread, loadConversation, returnHint]);

  // ── Turn normalisation ────────────────────────────────────────────────────
  // Node returns the persisted, bounded turn. We keep both the legacy
  // RevResponse (for the existing sections renderer) and the evidence-bearing
  // payload so verified facts, hypotheses and unknowns are never dropped.
  function normaliseTurn(data: RevTurnPayload): { content: string | RevResponse; payload?: RevAnswerPayload } {
    const responseType = (data?.response_type || "analysis") as ResponseType;
    // Legacy `RevResponse` models only the persisted numeric `{ score, basis }`
    // confidence. The wire type is a union with the newer evidence-derived
    // contract, which `normaliseRevAnswer` handles and `RevInvestigationView`
    // renders; taking it here would show the badge the newer path hides.
    const legacyConfidence = data?.response?.confidence;
    const numericConfidence =
      legacyConfidence && "score" in legacyConfidence ? legacyConfidence : undefined;
    const revResponse: RevResponse = {
      response_type: responseType,
      text: data?.text,
      situation: data?.response?.situation ?? data?.situation,
      insight: data?.response?.insight ?? data?.insight,
      implication: data?.response?.implication ?? data?.implication,
      recommendation: data?.response?.recommendation ?? data?.recommendation,
      confidence: numericConfidence ?? (
        data?.confidence_score !== undefined
          ? { score: data.confidence_score, basis: data.confidence_basis || "" }
          : undefined
      ),
      actions: (data?.response?.actions || data?.actions || []).map((action) => ({
        label: action.label,
        tool: action.tool ?? null,
        params: action.params ?? {},
      })),
      agents_used: data?.meta?.agents_used || data?.agents_used || [],
      warnings: data?.response?.warnings || data?.warnings || [],
    };
    const payload = normaliseRevAnswer(data);
    return { content: revResponse, payload };
  }

  // ── Conversation naming ───────────────────────────────────────────────────
  // After the first turn of a new conversation, ask for a model-written title
  // (the server keeps its varied draft title when the model is unavailable).
  const nameConversation = useCallback(async (id: string) => {
    setNamingId(id);
    const title = await requestConversationTitle(id);
    if (title) {
      titleOverridesRef.current = { ...titleOverridesRef.current, [id]: title };
      setTitleOverrides(titleOverridesRef.current);
      setConversations(previous => previous.map(conversation => conversation.id === id ? { ...conversation, title } : conversation));
    }
    setNamingId(current => current === id ? null : current);
  }, []);

  // ── Send message (streamed) ───────────────────────────────────────────────
  // Streams plan/step/evidence frames so the merchant watches the
  // investigation happen; the final frame is the persisted, validated turn.
  // Image turns fall back to the non-streaming endpoint, which is the only
  // path that carries attachments — never silently drop an attachment.
  // `inputMode: "voice"`: Rev's voice delegated this question during a live
  // call. It runs the same grounded pipeline and lands in the thread, but
  // never touches the composer draft or attachment, and resolves with the
  // written answer so the voice can explain it.
  const send = useCallback(async (text: string, options?: { inputMode?: "voice" }): Promise<VoiceAskOutcome | null> => {
    const voice = options?.inputMode === "voice";
    const trimmedLen = text.trim().length;
    if (!trimmedLen || trimmedLen > MAX_QUESTION_LENGTH || turnPendingRef.current || convLoading || convError || convNotFound || findingLoading || findingError || (findingId !== null && !findingContext)) {
      return voice ? { ok: false, reason: turnPendingRef.current ? "busy" : "blocked" } : null;
    }
    if (!voice && (findingRetryDraft?.requiresImage || findingRetryDraft?.attachmentUnknown) && !imageAttachment) return null;
    let voiceOutcome: VoiceAskOutcome | null = null;
    const turn = ++turnRequestRef.current;
    turnPendingRef.current = true;
    pinnedRef.current = true;
    // A pending retry draft means this submission recovers a prior failed turn.
    announce(findingRetryDraft ? "Retrying your question." : "Sending your question.");
    const isCurrent = () => turn === turnRequestRef.current;
    const topicChange = EXPLICIT_FINDING_TOPIC_CHANGE.test(text);
    const turnFindingId = topicChange ? undefined : findingContext?.id;
    if (topicChange) setFindingContext(null);
    const findingRejected = (code?: string) => {
      if (isCurrent() && turnFindingId && code && FINDING_ERRORS.includes(code)) setFindingError(cleanError(code));
    };
    let turnConversationId = activeId;
    const startedNewConversation = !activeId;
    const adoptConversation = (id?: string | null) => {
      if (!isCurrent() || !id || id === turnConversationId) return;
      turnConversationId = id;
      if (startedNewConversation) setNamingId(id);
      conversationRequestRef.current += 1;
      justCreatedIdRef.current = id;
      turnCreatedIdRef.current = id;
      justCreatedFindingRef.current = turnFindingId ?? null;
      setActiveId(id);
      navigate(revConversationRoute(id, turnFindingId ?? null, returnHint), { replace: true });
    };
    const trimmed = text.trim();
    const previousSubmission = voice ? null : draftSubmissionRef.current;
    const submissionId = previousSubmission
      && previousSubmission.message === trimmed
      && previousSubmission.conversationId === activeId
      && previousSubmission.findingId === turnFindingId
      ? previousSubmission.id : crypto.randomUUID();
    // Retained only while acceptance is unknown. An explicit edit, accepted
    // response, or intentional new turn gets its own idempotency scope.
    if (!voice) {
      draftSubmissionRef.current = {
        id: submissionId, message: trimmed, conversationId: activeId, findingId: turnFindingId,
      };
      inputEditedRef.current = true;
      // Acceptance is authoritative. The draft and attachment remain available
      // until the server has persisted the question (meta for SSE, a successful
      // JSON envelope for image turns), including across retry/navigation races.
      setFindingRetryDraft(null);
      if (inputRef.current) inputRef.current.style.height = "auto";
    }
    const turnImage = voice ? null : imageAttachment;
    const sid = `r${Date.now()}-${turn}`;
    setMessages(prev => {
      const placeholder: Message = { id: sid, role: "rev", content: "", timestamp: new Date(), isStreaming: true, steps: [], persistence: "unknown", imageAssisted: Boolean(turnImage), startedAt: Date.now() };
      const question: Message = { id: `u${Date.now()}-${turn}`, role: "user", content: trimmed, timestamp: new Date(), imageAssisted: Boolean(turnImage), imagePreview: turnImage?.preview, voice: voice || undefined };
      const index = !voice && findingRetryDraft?.recoverInPlace ? prev.findIndex(message => message.id === findingRetryDraft.messageId) : -1;
      if (index === prev.length - 1 && index > 0 && prev[index].persistence === "not-persisted") {
        return prev.map((message, position) => position === index ? placeholder
          : position === index - 1 && message.role === "user" ? { ...message, content: trimmed } : message);
      }
      return [...prev, question, placeholder];
    });
    setThinking(true);

    const patch = (updater: (message: Message) => Message) => {
      if (isCurrent()) setMessages(prev => isCurrent() ? prev.map(message => (message.id === sid ? updater(message) : message)) : prev);
    };
    const upsertStep = (step: InvestigationStep) => {
      patch(message => {
        const steps = message.steps ? [...message.steps] : [];
        const index = steps.findIndex(existing => existing.id === step.id || existing.tool === step.tool);
        if (index >= 0) steps[index] = { ...steps[index], ...step };
        else steps.push(step);
        return { ...message, steps };
      });
    };

    const capturedImage = turnImage;
    const acceptDraft = () => {
      if (!isCurrent() || voice) return;
      draftSubmissionRef.current = null;
      setInput("");
      if (inputRef.current) inputRef.current.style.height = "auto";
      if (capturedImage) setImageAttachment(null);
    };

    if (capturedImage) {
      try {
        const body: Record<string, unknown> = { message: trimmed, request_id: submissionId };
        if (activeId) body.conversation_id = activeId;
        if (turnFindingId) body.finding_id = turnFindingId;
        body.image_base64 = capturedImage.base64;
        body.image_media_type = capturedImage.mediaType;

        const res = await api.post<RevTurnPayload>("/rev/chat", body);
        if (!isCurrent()) return null;
        const data = res.data;
        if (!data?.success) {
          const persisted = typeof data?.conversation_id === "string";
          if (persisted) { acceptDraft(); adoptConversation(data.conversation_id); }
          findingRejected(data?.error?.code);
          const failCode = typeof data?.error?.code === "string" ? data.error.code : null;
          const failure = classifyRevResponseError(failCode);
          patch(message => ({
            ...message, isStreaming: false, hasError: true,
            errorCode: failCode ?? undefined,
            retryable: failure.retryable,
            retryAfterSeconds: failure.retryAfterSeconds,
            persistence: persisted ? "persisted" : failCode && FINDING_ERRORS.includes(failCode) ? "not-persisted" : "unknown",
            content: cleanError(failCode ?? undefined),
          }));
        } else {
          acceptDraft();
          adoptConversation(data.conversation_id);
          void loadConversations();
          const { content, payload } = normaliseTurn(data);
          patch(message => ({ ...message, isStreaming: false, content, payload, persistence: "persisted", durationMs: elapsedSince(message.startedAt) }));
        }
      } catch (err) {
        const code = responseErrorCode(err);
        const failedTurn = err instanceof ApiError ? err.body as { conversation_id?: unknown } | undefined : undefined;
        const persisted = typeof failedTurn?.conversation_id === "string";
        if (persisted) { acceptDraft(); adoptConversation(failedTurn.conversation_id as string); }
        findingRejected(code);
        const failure = classifyRevFailure(err, code);
        const msg = revTurnMessage(code, err);
        patch(message => ({ ...message, isStreaming: false, hasError: true, errorCode: code,
          retryable: failure.retryable, retryAfterSeconds: failure.retryAfterSeconds, content: msg,
          persistence: persisted ? "persisted" : code && FINDING_ERRORS.includes(code) ? "not-persisted" : "unknown" }));
      } finally {
        if (isCurrent()) {
          turnPendingRef.current = false;
          setThinking(false);
        }
        if (startedNewConversation && turnConversationId) void nameConversation(turnConversationId);
      }
      return null;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    let finalRejected = false;
    let accepted = false;

    try {
      const result = await streamRevAnswer({
        message: trimmed,
        requestId: submissionId,
        conversationId: activeId,
        findingId: turnFindingId,
        inputMode: voice ? "voice" : undefined,
        signal: controller.signal,
        handlers: {
          onMeta: ({ conversation_id }) => {
            acceptDraft();
            adoptConversation(conversation_id);
            if (conversation_id) {
              patch(message => ({ ...message, persistence: "persisted" }));
              if (!accepted) { accepted = true; announce("Your message was received."); }
            }
          },
          onPlan: (plan) => {
            if (plan.steps?.length) patch(message => ({ ...message, steps: plan.steps }));
          },
          onStep: upsertStep,
          onEvidence: (evidence) => {
            patch(message => ({
              ...message,
              payload: {
                ...(message.payload ?? { read_only: true, response_type: "analysis", text: "" }),
                evidence,
              } as RevAnswerPayload,
            }));
          },
          onFinal: (payload) => {
            if (!isCurrent()) return;
            if (payload.success === false) {
              finalRejected = true;
              const code = (payload as RevAnswerPayload & { error?: { code?: string } }).error?.code;
              findingRejected(code);
              const failure = classifyRevResponseError(code);
              voiceOutcome = { ok: false, reason: "failed", message: cleanError(code) };
              patch(message => ({ ...message, isStreaming: false, hasError: true, errorCode: code,
                retryable: failure.retryable, retryAfterSeconds: failure.retryAfterSeconds, content: cleanError(code),
                // Phase 5D: evidence frames received before the failure are
                // real retrieved records — preserved, never wiped.
                persistence: message.persistence !== "persisted" && code && FINDING_ERRORS.includes(code) ? "not-persisted" : message.persistence }));
              return;
            }
            acceptDraft();
            adoptConversation(payload.conversation_id);
            const { content, payload: normalised } = normaliseTurn(payload);
            if (voice) {
              const answer = answerCopyText({ id: sid, role: "rev", content, payload: normalised, timestamp: new Date() });
              voiceOutcome = answer.trim() ? { ok: true, answer } : { ok: false, reason: "failed" };
            }
            patch(message => ({
              ...message,
              isStreaming: false,
              persistence: "persisted",
              content,
              payload: normalised,
              durationMs: elapsedSince(message.startedAt),
              steps: payload.investigation?.steps?.length ? payload.investigation.steps : message.steps,
            }));
            announce("Your answer is ready.");
          },
        },
      });

      if (!isCurrent()) return voice ? { ok: false, reason: "cancelled" } : null;
      if (!finalRejected) adoptConversation(result.conversationId);
      patch(message => {
        if (message.hasError) return { ...message, isStreaming: false };
        if (controller.signal.aborted) return { ...message, isStreaming: false, cancelled: true };
        if (message.payload) return { ...message, isStreaming: false };
        return {
          ...message, isStreaming: false, hasError: true, retryable: true,
          content: result.completed
            ? "Rev finished without returning an answer. Please try again."
            : "This response was interrupted. You can generate it again.",
        };
      });
      void loadConversations();
    } catch (err) {
      if (controller.signal.aborted) {
        voiceOutcome = { ok: false, reason: "cancelled" };
        patch(message => ({ ...message, isStreaming: false, cancelled: true }));
      } else {
        const code = responseErrorCode(err) ?? "";
        findingRejected(code);
        if (err instanceof RevStreamError && err.conversationId && isCurrent()) {
          // The server accepted and recorded this turn (or replayed a recorded
          // failure). The draft's idempotency key is spent: a resend must be a
          // new submission, not a replay of this failure.
          acceptDraft();
          adoptConversation(err.conversationId);
          patch(message => ({ ...message, persistence: "persisted" }));
        }
        const failure = classifyRevFailure(err, code);
        const msg = revTurnMessage(code, err);
        voiceOutcome = { ok: false, reason: "failed", message: msg };
        patch(message => ({ ...message, isStreaming: false, hasError: true, errorCode: code,
          retryable: failure.retryable, retryAfterSeconds: failure.retryAfterSeconds, content: msg,
          persistence: message.persistence !== "persisted" && FINDING_ERRORS.includes(code) ? "not-persisted" : message.persistence }));
      }
    } finally {
      if (startedNewConversation && turnConversationId) void nameConversation(turnConversationId);
      if (isCurrent()) {
        if (abortRef.current === controller) abortRef.current = null;
        turnPendingRef.current = false;
        setThinking(false);
        if (topicChange && findingId) {
          navigate(revConversationRoute(turnConversationId, null, returnHint), { replace: true });
        }
      }
    }
    return voice ? (voiceOutcome ?? { ok: false, reason: "failed" }) : null;
  }, [activeId, convLoading, convError, convNotFound, findingId, findingContext, findingLoading, findingError, findingRetryDraft, navigate, imageAttachment, loadConversations, returnHint, nameConversation]);

  // ── Live voice call (ChatGPT Voice-style) ─────────────────────────────────
  // Rev's voice handles the conversation; store questions it delegates run
  // through `send` as normal grounded turns, so their answers and evidence
  // land in this thread while the voice explains them.
  const sendRef = useRef(send);
  sendRef.current = send;
  const askByVoice = useCallback(async (question: string): Promise<VoiceAskOutcome> => {
    const outcome = await sendRef.current(question, { inputMode: "voice" });
    return outcome ?? { ok: false, reason: "failed" };
  }, []);
  // A call is a conversation, like a typed chat: a call started outside one
  // gets its own from the server, which the page adopts right away (URL,
  // history, title) so every spoken line and investigated answer lands in it.
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const findingIdRef = useRef(findingId);
  findingIdRef.current = findingId;
  const callNamedRef = useRef<string | null>(null);
  const callHistoryRefreshRef = useRef(0);
  const adoptCallConversation = useCallback((id: string, created: boolean) => {
    callNamedRef.current = null;
    if (!created || activeIdRef.current === id) return;
    conversationRequestRef.current += 1;
    newChatIntentRef.current = false;
    justCreatedIdRef.current = id;
    turnCreatedIdRef.current = id;
    justCreatedFindingRef.current = findingIdRef.current;
    setActiveId(id);
    navigate(revConversationRoute(id, findingIdRef.current, returnHint), { replace: true });
  }, [navigate, returnHint]);
  const callLinesSaved = useCallback((id: string, saved: CallSaveState) => {
    // Title the chat once there is enough said to summarise; the history list
    // picks the call up (moved to the top) as its first lines are saved.
    if (callNamedRef.current !== id && saved.userWords >= 6) {
      callNamedRef.current = id;
      void nameConversation(id).then(() => { void loadConversations(); });
    } else if (Date.now() - callHistoryRefreshRef.current > 20_000) {
      callHistoryRefreshRef.current = Date.now();
      void loadConversations();
    }
  }, [loadConversations, nameConversation]);
  const callEnded = useCallback((info: CallEndedInfo) => {
    const { conversationId: kept, callConversationId, saved } = info;
    if (!kept) {
      // Nothing was said: the server removed the call's empty conversation.
      if (info.created && callConversationId && activeIdRef.current === callConversationId) {
        newChatIntentRef.current = true;
        turnCreatedIdRef.current = null;
        navigate(revConversationRoute(null, findingIdRef.current, returnHint), { replace: true });
      }
      void loadConversations();
      return;
    }
    if (saved.lines > 0 && callNamedRef.current !== kept) {
      callNamedRef.current = kept;
      void nameConversation(kept).then(() => { void loadConversations(); });
      return;
    }
    void loadConversations();
  }, [loadConversations, nameConversation, navigate, returnHint]);
  const call = useRevLiveCall({
    conversationId: activeId, onAsk: askByVoice,
    onConversation: adoptCallConversation, onSaved: callLinesSaved, onEnded: callEnded,
  });
  const { inCall: callActive, end: endCall, clearTranscript: clearCallTranscript } = call;
  // Compile the call orb's shader while the page is idle, so opening a call
  // paints the orb on its first frame.
  const callSupported = call.supported;
  useEffect(() => (callSupported ? prewarmRevOrbWhenIdle() : undefined), [callSupported]);
  // Opening another conversation (or a new one) hangs up and clears the call
  // transcript. The conversation a call creates with its first spoken
  // question keeps the call going.
  const callConversationRef = useRef<string | null>(activeId);
  useEffect(() => {
    const previous = callConversationRef.current;
    callConversationRef.current = activeId;
    if (previous === activeId) return;
    if (previous === null && activeId !== null && activeId === turnCreatedIdRef.current) return;
    if (callActive) endCall("hangup");
    clearCallTranscript();
  }, [activeId, callActive, endCall, clearCallTranscript]);

  // ── Stop generation ───────────────────────────────────────────────────────
  const stopGeneration = useCallback(() => {
    turnRequestRef.current += 1;
    turnPendingRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    setThinking(false);
    setMessages(previous => previous.map(message => message.isStreaming ? { ...message, isStreaming: false, cancelled: true } : message));
  }, []);

  // ── True server retry (Phase 5D) ──────────────────────────────────────────
  // POST /rev/conversation/:id/retry reuses the persisted user message
  // server-side: no duplicate question, no duplicate failed turns. The retried
  // answer arrives as one JSON final (the endpoint forwards to the JSON chat
  // handler, not SSE), so the bubble shows an honest busy state and renders
  // the full answer when it arrives — never fake token streaming.
  const executeServerRetry = useCallback(async (question: string, bubbleId: string, convId: string, draftFallback?: {
    messageId: string; recoverInPlace: boolean; requiresImage: boolean;
    attachmentUnknown: boolean; persistenceUnknown: boolean;
  }) => {
    const turn = ++turnRequestRef.current;
    turnPendingRef.current = true;
    const isCurrent = () => turn === turnRequestRef.current;
    announce("Retrying your question.");
    setThinking(true);
    const controller = new AbortController();
    abortRef.current = controller;
    setMessages(prev => prev.map(message => message.id === bubbleId
      ? {
        ...message, isStreaming: true, hasError: false, errorCode: undefined,
        retryable: undefined, retryAfterSeconds: undefined, cancelled: false,
        content: "", steps: [], payload: undefined, startedAt: Date.now(), durationMs: undefined,
      }
      : message));
    try {
      const res = await api.post<RevTurnPayload>(
        `/rev/conversation/${encodeURIComponent(convId)}/retry`,
        { message: question },
        { signal: controller.signal, timeoutMs: RETRY_REQUEST_TIMEOUT_MS },
      );
      if (!isCurrent()) return;
      const data = res.data;
      if (!data?.success) {
        const code = typeof data?.error?.code === "string" ? data.error.code : null;
        const failure = classifyRevResponseError(code);
        setMessages(prev => prev.map(message => message.id === bubbleId ? {
          ...message, isStreaming: false, hasError: true, errorCode: code ?? undefined,
          retryable: failure.retryable, retryAfterSeconds: failure.retryAfterSeconds,
          content: cleanError(code ?? undefined),
        } : message));
        return;
      }
      void loadConversations();
      const { content, payload } = normaliseTurn(data);
      if (!isCurrent()) return;
      setMessages(prev => prev.map(message => message.id === bubbleId ? {
        ...message, isStreaming: false, persistence: "persisted", content, payload,
        steps: data.investigation?.steps?.length ? data.investigation.steps : message.steps,
        durationMs: elapsedSince(message.startedAt),
      } : message));
      announce("Your answer is ready.");
    } catch (err) {
      if (!isCurrent()) return;
      if (controller.signal.aborted) {
        setMessages(prev => prev.map(message => message.id === bubbleId
          ? { ...message, isStreaming: false, cancelled: true } : message));
        return;
      }
      const code = responseErrorCode(err);
      if (code === "RETRY_ALREADY_COMPLETED") {
        // The server holds the completed turn while the browser saw a failure
        // (lost final, refresh mid-stream). Rehydrate from the truth.
        announce("This answer already completed. Refreshing the conversation.");
        if (abortRef.current === controller) abortRef.current = null;
        turnPendingRef.current = false;
        setThinking(false);
        void loadConversation(convId);
        return;
      }
      if (code === "RETRY_IMAGE_REQUIRED") {
        // The failed question needs its image again: reopen it as an explicit
        // draft that requires re-attaching, exactly like a fresh image turn.
        if (abortRef.current === controller) abortRef.current = null;
        turnPendingRef.current = false;
        setThinking(false);
        setFindingRetryDraft({
          messageId: bubbleId, recoverInPlace: false, requiresImage: true,
          attachmentUnknown: false, persistenceUnknown: false,
        });
        inputEditedRef.current = true;
        setInput(question);
        announce(cleanError(code));
        inputRef.current?.focus();
        setMessages(prev => prev.map(message => message.id === bubbleId
          ? { ...message, isStreaming: false } : message));
        return;
      }
      if (code === "RETRY_NOT_ELIGIBLE" && draftFallback) {
        // The question was never persisted (failure before acceptance), so
        // there is nothing to reuse: hand it back as an explicit draft to
        // resend, instead of stranding the merchant on a dead end.
        if (abortRef.current === controller) abortRef.current = null;
        turnPendingRef.current = false;
        setThinking(false);
        setFindingRetryDraft(draftFallback);
        inputEditedRef.current = true;
        setInput(question);
        announce("This answer could not be retried in place. Your question is ready to send again.");
        inputRef.current?.focus();
        setMessages(prev => prev.map(message => message.id === bubbleId
          ? { ...message, isStreaming: false } : message));
        return;
      }
      const failure = classifyRevFailure(err, code);
      const failedBody = err instanceof ApiError ? err.body as { conversation_id?: unknown } | undefined : undefined;
      const failedPersisted = typeof failedBody?.conversation_id === "string";
      setMessages(prev => prev.map(message => message.id === bubbleId ? {
        ...message, isStreaming: false, hasError: true, errorCode: code,
        retryable: failure.retryable, retryAfterSeconds: failure.retryAfterSeconds,
        persistence: failedPersisted ? "persisted" : message.persistence,
        content: revTurnMessage(code, err),
      } : message));
    } finally {
      if (isCurrent()) {
        if (abortRef.current === controller) abortRef.current = null;
        turnPendingRef.current = false;
        setThinking(false);
      }
    }
  }, [announce, loadConversation, loadConversations]);

  // Finding requests append new turns on the server. Only confirmed rejected,
  // unpersisted attempts can be recovered in place in the local thread.
  // Phase 5D: a failed or cancelled turn whose question is persisted and
  // latest is retried in place through the server retry endpoint. Anything
  // else keeps the pre-filled draft: a successful turn (regenerate as an
  // explicit new turn), a confirmed never-persisted attempt (nothing to
  // reuse), a superseded failure (its question is no longer the latest — the
  // server would re-run a newer turn), or an image-assisted question (its
  // bytes are not persisted and must be re-attached). An unconfirmed attempt
  // tries the server retry first and falls back to the draft on mismatch.
  const handleRetry = useCallback(async (source?: Message) => {
    if (turnPendingRef.current || convLoading || convError || convNotFound || findingLoading || findingError) return;
    // Saved spoken lines are not turns: retry works on questions and answers only.
    const turns = messages.filter(isTurn);
    const previous = source ?? [...turns].reverse().find(message => message.role === "rev");
    if (!previous || previous.transcript) return;
    const index = turns.findIndex(message => message.id === previous?.id);
    const questionMessage = turns.slice(0, index).reverse().find(message => message.role === "user");
    const question = questionMessage?.content;
    if (typeof question !== "string" || !question.trim()) return;
    const requiresImage = previous?.imageAssisted === true || questionMessage?.imageAssisted === true;
    const attachmentUnknown = previous?.imageAssisted === undefined && questionMessage?.imageAssisted === undefined;
    const prefillDraft = () => {
      setFindingRetryDraft({
        messageId: previous.id,
        recoverInPlace: previous?.persistence === "not-persisted" && index === turns.length - 1,
        requiresImage,
        attachmentUnknown,
        persistenceUnknown: previous?.persistence !== "persisted" && previous?.persistence !== "not-persisted",
      });
      inputEditedRef.current = true;
      setInput(question);
      inputRef.current?.focus();
    };
    if (!previous.hasError && !previous.cancelled) { prefillDraft(); return; }
    if (requiresImage) { prefillDraft(); return; }
    if (previous.persistence === "not-persisted") { prefillDraft(); return; }
    if (!activeId || index !== turns.length - 1) { prefillDraft(); return; }
    // An unconfirmed ("unknown") attempt may still have been accepted — try
    // the server retry, falling back to the draft if there is nothing to reuse.
    const draftFallback = previous.persistence === "persisted" ? undefined : {
      messageId: previous.id,
      recoverInPlace: false,
      requiresImage,
      attachmentUnknown,
      persistenceUnknown: true,
    };
    await executeServerRetry(question.trim(), previous.id, activeId, draftFallback);
  }, [activeId, announce, convLoading, convError, convNotFound, executeServerRetry, findingLoading, findingError, messages]);

  // Phase 5D: a refresh or interruption after acceptance leaves a persisted
  // user question with no Rev turn after it. The retry endpoint reuses exactly
  // that question, so the merchant gets a "Generate response" recovery instead
  // of retyping — and no duplicate question is ever created.
  // A call's spoken lines are a conversation of their own (Rev answered out
  // loud), so a trailing spoken line never asks for a written response.
  const lastTurn = useMemo(() => [...messages].reverse().find(isTurn) ?? null, [messages]);
  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const danglingUserTurn = !thinking && !convLoading && !convError && !convNotFound && !callActive
    && activeId !== null && lastMessage !== null && lastMessage === lastTurn
    && lastMessage.role === "user"
    && lastMessage.persistence !== "not-persisted";
  const retryDanglingTurn = useCallback(() => {
    if (turnPendingRef.current || !danglingUserTurn || !activeId) return;
    const last = messages[messages.length - 1];
    if (typeof last.content !== "string" || !last.content.trim()) return;
    if (last.imageAssisted === true) {
      // Same honesty rule as handleRetry: re-attach, never re-run imageless.
      setFindingRetryDraft({
        messageId: last.id, recoverInPlace: false, requiresImage: true,
        attachmentUnknown: false, persistenceUnknown: false,
      });
      inputEditedRef.current = true;
      setInput(last.content);
      inputRef.current?.focus();
      return;
    }
    const sid = `r${Date.now()}-retry`;
    const question = last.content.trim();
    setMessages(prev => [...prev, {
      id: sid, role: "rev", content: "", timestamp: new Date(),
      isStreaming: true, steps: [], persistence: "unknown",
    }]);
    void executeServerRetry(question, sid, activeId);
  }, [activeId, danglingUserTurn, executeServerRetry, messages]);

  const handleKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); }
  };
  const resize = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    inputEditedRef.current = true;
    setInput(e.target.value);
    // Height follows content inside InputToolbar (pill composer auto-grow).
  };
  const copy = async (text: string) => {
    const request = ++copyRequestRef.current;
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = null;
    setCopied(false);
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(text);
      if (request !== copyRequestRef.current) return;
      setCopied(true);
      copyTimerRef.current = setTimeout(() => {
        if (request !== copyRequestRef.current) return;
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      if (request === copyRequestRef.current) setCopyError("The answer could not be copied. Select the text and copy it manually.");
    }
  };

  // ── Answer feedback (ChatGPT-UI study §5: thumbs in the action dock) ───────
  // Optimistic with an honest revert: if the write does not land, the UI must
  // not claim it did. Clicking the active rating clears it — the backend row
  // only ever holds an explicit current choice.
  const submitFeedback = useCallback(async (msg: Message, rating: "up" | "down") => {
    const messageId = typeof msg.payload?.message_id === "string" && msg.payload.message_id
      ? msg.payload.message_id
      : null;
    if (!messageId) return;
    const previous = msg.feedback ?? null;
    const next = previous === rating ? null : rating;
    setMessages(list => list.map(item => (item.id === msg.id ? { ...item, feedback: next } : item)));
    try {
      await api.post("/rev/message-feedback", { message_id: messageId, rating: next });
    } catch {
      setMessages(list => list.map(item => (item.id === msg.id ? { ...item, feedback: previous } : item)));
    }
  }, []);

  // ── Read aloud (ChatGPT-UI study §5: TTS in the action dock) ───────────────
  // Feature-detected: the button exists only where the platform can actually
  // speak. Speech never survives a new turn or leaving the page.
  const speechSupported = typeof window !== "undefined" && "speechSynthesis" in window
    && typeof window.SpeechSynthesisUtterance !== "undefined";
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const stopSpeech = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeakingId(null);
  }, []);
  const toggleReadAloud = useCallback((msg: Message) => {
    if (!speechSupported) return;
    if (speakingId === msg.id) {
      stopSpeech();
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(answerCopyText(msg));
    const clear = () => setSpeakingId(current => (current === msg.id ? null : current));
    utterance.onend = clear;
    utterance.onerror = clear;
    setSpeakingId(msg.id);
    window.speechSynthesis.speak(utterance);
  }, [speechSupported, speakingId, stopSpeech]);
  // A new turn never talks over the merchant: speech stops when Rev starts.
  useEffect(() => { if (thinking) stopSpeech(); }, [thinking, stopSpeech]);
  // Never leave the page speaking.
  useEffect(() => () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  const handleFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) acceptImageFile(file);
  };
  // Pasting an image into the composer attaches it, like ChatGPT. Text paste
  // is untouched.
  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const file = Array.from(event.clipboardData?.files ?? []).find(entry => entry.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    acceptImageFile(file);
  };
  const acceptImageFile = (file: File) => {
    setAttachmentError(null);
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type) || file.size > 5 * 1024 * 1024) {
      setAttachmentError("Choose a JPEG, PNG, WebP or GIF image under 5 MB. Other files and videos are not supported.");
      return;
    }
    // Selecting a valid image is fresh composition intent, including while
    // FileReader is still pending. A late initial history response cannot
    // silently navigate to another conversation and discard the attachment.
    inputEditedRef.current = true;
    const request = conversationRequestRef.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (request !== conversationRequestRef.current) return;
      const preview = typeof reader.result === "string" ? reader.result : "";
      if (!preview.includes(",")) { setAttachmentError("This image could not be read. Please try again."); return; }
      setImageAttachment({ base64: preview.split(",")[1], mediaType: file.type, preview, name: file.name });
    };
    reader.onerror = () => { if (request === conversationRequestRef.current) setAttachmentError("This image could not be read. Please try again."); };
    reader.readAsDataURL(file);
  };
  const removeAttachment = () => setImageAttachment(null);

  const deleteConv = async (id: string) => {
    if (deletingConvId) return;
    const request = conversationRequestRef.current;
    setDeletingConvId(id);
    setDeleteError(null);
    try {
      await api.delete(`/rev/conversation/${encodeURIComponent(id)}`);
      void loadConversations();
      setConversations(prev => prev.filter(c => c.id !== id));
      setDeleteConfirmId(null);
      if (activeId === id && request === conversationRequestRef.current) newChat();
    } catch {
      setDeleteError("Could not delete this conversation. Please try again.");
    } finally {
      setDeletingConvId(null);
    }
  };
  const renameConv = (id: string) => {
    const conv = conversations.find(c => c.id === id);
    setRenameValue(conv?.title ?? "");
    setRenameError(null);
    setRenameStatus("idle");
    setRenameModalId(id);
  };
  const submitRename = async () => {
    if (!renameModalId || !renameValue.trim() || renameStatus !== "idle") return;
    const id = renameModalId;
    const title = renameValue.trim().slice(0, 100);
    setRenameError(null);
    setRenameStatus("saving");
    try {
      await api.patch(`/rev/conversation/${encodeURIComponent(id)}/title`, { title });
      if (titleOverridesRef.current[id]) {
        const { [id]: _renamed, ...rest } = titleOverridesRef.current;
        titleOverridesRef.current = rest;
        setTitleOverrides(rest);
      }
      void loadConversations();
      setConversations(prev => prev.map(c => c.id === id ? { ...c, title } : c));
      setRenameStatus("saved");
      window.setTimeout(() => {
        setRenameModalId(current => current === id ? null : current);
        setRenameStatus(current => current === "saved" ? "idle" : current);
      }, 650);
    } catch {
      setRenameError("Could not rename this conversation. Please try again.");
      setRenameStatus("idle");
    }
  };

  // Theme
  // Dark is neutral pure black (canvas #000, panels #0D0D0D, hairlines
  // #262626), matching the sidebar and Command Center. Never navy.
  const bg   = isDark ? "#000000" : "#f7f8fc";
  const card = isDark ? "#0D0D0D" : "#ffffff";
  const bdr  = isDark ? "#262626" : "#e8eaf0";
  const t1   = isDark ? "#F5F5F5" : "#1a1a2e";
  const t2   = isDark ? "#A3A3A3" : "#64748b";
  const t4   = t2;

  const inputProps = {
    inputRef, value: input, onChange: resize, onKeyDown: handleKey, onPaste: handlePaste,
    onDictate: (text: string) => { inputEditedRef.current = true; setInput(text); },
    onSend: () => send(input), onFile: handleFile,
    onCall: () => { void call.start(); }, callSupported: call.supported,
    attachment: imageAttachment, onRemoveAttachment: removeAttachment,
    thinking,
    disabled: findingLoading || Boolean(findingError),
    sendDisabled: Boolean((findingRetryDraft?.requiresImage || findingRetryDraft?.attachmentUnknown) && !imageAttachment),
    onStop: stopGeneration,
    card, border: bdr, t1, t2, isDark,
  };

  const hasMessages = messages.length > 0;
  // A live call shows the thread (with its transcript) even before any message.
  const showThread = hasMessages || call.transcript.length > 0 || call.inCall;
  const timeline = useMemo(() => mergeTimeline(messages, call.transcript), [messages, call.transcript]);
  // The newest Rev turn keeps its action dock visible (older ones reveal on hover).
  const latestRevId = useMemo(() => [...messages].reverse().find(message => message.role === "rev" && isTurn(message))?.id ?? null, [messages]);
  const starters = useMemo(() => buildStarters(storeContext), [storeContext]);
  // Phase 5E header: the title is the active conversation's stored title (a
  // model-written or draft title from the server, or the merchant's rename).
  // A brand-new conversation reads "New conversation" until it is named.
  // A call's own conversation reads "New conversation" until it is titled too.
  const unnamedCallThread = activeId !== null && call.conversationId === activeId && !titleOverrides[activeId]
    && !conversations.find(entry => entry.id === activeId)?.title?.trim();
  const activeTitle = !activeId || namingId === activeId || unnamedCallThread
    ? "New conversation"
    : (titleOverrides[activeId] || conversations.find(entry => entry.id === activeId)?.title?.trim() || "Untitled conversation");
  // "Investigating…" only while a turn is really running store checks.
  const investigating = messages.some(message => message.isStreaming && (message.steps?.length ?? 0) > 0);

  return (
    <MotionConfig reducedMotion="user">
    <style>{`
      .rev-workspace :is(button,input):focus-visible, [data-rev-modal] :is(button,input):focus-visible { outline: 2px solid ${workspaceDesign.color.focus}; outline-offset: 3px; }
      @media (prefers-reduced-motion: reduce) { .rev-workspace *, [data-rev-modal], [data-rev-modal] * { animation: none !important; transition: none !important; scroll-behavior: auto !important; } }
      .rev-dock-btn { width: 36px; height: 36px; }
      @media (pointer: coarse) { .rev-dock-btn { width: 44px; height: 44px; } }
      /* ChatGPT-UI study §5 + adoption R2: the newest answer always shows its
         dock; older answers reveal it on hover or keyboard focus, and only on
         fine pointers, so touch users never lose the actions. */
      @media (hover: hover) and (pointer: fine) {
        .rev-turn-rev[data-latest="false"] .rev-dock { opacity: 0; transition: opacity 150ms ease; }
        .rev-turn-rev[data-latest="false"]:hover .rev-dock,
        .rev-turn-rev[data-latest="false"]:focus-within .rev-dock { opacity: 1; }
      }
      .rev-composer-dock { background: linear-gradient(to bottom, transparent, ${bg} 38%); }
      /* History rows: one compact line per conversation. Actions reveal on
         hover or keyboard focus for fine pointers (always shown on touch, and
         on the open conversation); a title only gives up room for them while
         they are visible. */
      .rev-history-link { padding-right: 76px; }
      @media (hover: hover) and (pointer: fine) {
        .rev-history-row .rev-history-actions { opacity: 0; transition: opacity 150ms ease; }
        .rev-history-row .rev-history-link { padding-right: 12px; }
        .rev-history-row:hover .rev-history-actions,
        .rev-history-row:focus-within .rev-history-actions,
        .rev-history-row:has([aria-current="page"]) .rev-history-actions { opacity: 1; }
        .rev-history-row:hover .rev-history-link,
        .rev-history-row:focus-within .rev-history-link,
        .rev-history-row:has([aria-current="page"]) .rev-history-link { padding-right: 76px; }
      }
    `}</style>
    <div className="rev-workspace relative flex overflow-hidden"
      style={{ height: "calc(100dvh - var(--topbar-h, 64px))", margin: "-20px -20px 0", background: bg }}>

      <div className="flex flex-col flex-1 min-w-0 h-full">

      <InvestigationHeader
        contextual={findingId !== null || findingContext !== null}
        investigating={investigating}
        title={activeTitle}
        findingId={findingId}
        findingContext={findingContext}
        findingLoading={findingLoading}
        findingError={findingError}
        onNewChat={newChat}
        onRetryFinding={() => void loadFinding(findingId ?? findingContext?.id ?? "")}
        isDark={isDark} card={card} border={bdr} t1={t1} t2={t2}
        historyToggle={
          // History lives only in the drawer this opens (no persistent side
          // rail), so the workspace keeps its full width and one history has
          // one control, at the top right of every width.
          <button onClick={() => setMenuOpen(v => !v)}
            aria-label={menuOpen ? "Close conversation history" : "Open conversation history"} aria-expanded={menuOpen}
            title="Conversation history"
            className={`inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-[13px] font-semibold transition-colors duration-200 ${isDark ? "bg-white text-[#0C0A1D] hover:bg-[#EEEBFF]" : "bg-[#0C0A1D] text-white hover:bg-[#1F06AC]"}`}>
            <History size={15} aria-hidden="true" />
            <span className="max-sm:sr-only">History</span>
          </button>
        }
      />
        {findingRetryDraft && <div role="status" aria-label="Question recovery" className="max-h-[25dvh] shrink-0 overflow-y-auto px-4 py-2 text-xs" style={{ color: t1 }}>
          <p>{findingRetryDraft.recoverInPlace
            ? "This request was rejected before it was saved. Send to retry this question."
            : findingRetryDraft.persistenceUnknown
              ? "The previous request may have been saved. Sending again creates a new question and keeps the earlier attempt. Check conversation history if needed."
              : "Sending again creates a new question and keeps the earlier messages."}</p>
          {findingRetryDraft.requiresImage && <p className="mt-1">Reattach the original image before sending this question again.</p>}
          {findingRetryDraft.attachmentUnknown && <>
            <p className="mt-1">Attachments are not restored from history. Reattach any image used for this question, or explicitly continue with text only.</p>
            <button className="mt-2 rounded-lg border px-3 py-2 font-semibold" style={{ borderColor: bdr }}
              onClick={() => setFindingRetryDraft(current => current ? { ...current, attachmentUnknown: false } : null)}>Continue with text only</button>
          </>}
        </div>}
      {attachmentError && <p role="alert" className="px-4 py-2 text-sm" style={{ color: isDark ? "#fca5a5" : "#b91c1c" }}>{attachmentError}</p>}

      {/* Main content */}
      <div className="flex-1 min-h-0 relative">
      <div ref={scrollBoxRef} onScroll={handleScrollBoxScroll} data-testid="rev-scroll-box" className="absolute inset-0 overflow-y-auto" style={{ scrollbarWidth: "none" }}>

        {/* Conversation loading */}
        {convLoading && (
          <div role="status" className="flex items-center justify-center h-full">
            <div className="flex flex-col items-center gap-3">
              <div className="w-6 h-6 rounded-full border-2 border-t-transparent border-[#1F06AC] animate-spin" />
              <p className="text-[0.8rem]" style={{ color: t2 }}>Loading conversation...</p>
            </div>
          </div>
        )}

        {/* Conversation not found */}
        {convNotFound && !convLoading && (
          <div role="alert" className="flex items-center justify-center h-full">
            <div className="text-center">
              <p className="text-[1rem] font-semibold mb-2" style={{ color: t1 }}>Conversation not found</p>
              <p className="text-[0.85rem] mb-4" style={{ color: t2 }}>This conversation doesn't exist or you don't have access.</p>
              <button onClick={newChat}
                className="px-4 py-2 rounded-xl text-[0.85rem] font-semibold text-white"
                style={{ background: "#1F06AC" }}>
                Start new chat
              </button>
            </div>
          </div>
        )}

        {convError && !convLoading && <div role="alert" className="flex h-full items-center justify-center px-6">
          <div className="text-center" style={{ color: t1 }}>
            <p className="mb-4 text-sm">{convError}</p>
            <button onClick={() => activeId && void loadConversation(activeId)} aria-label="Retry conversation"
              className="rounded-xl px-4 py-2 text-sm font-semibold text-white" style={{ background: "#1F06AC" }}>Retry</button>
          </div>
        </div>}

        {activeId && !showThread && !convLoading && !convNotFound && !convError && (
          <p role="status" className="px-6 py-8 text-center text-sm" style={{ color: t2 }}>No messages in this conversation yet.</p>
        )}

        {/* Welcome screen */}
        {!showThread && !convLoading && !convNotFound && !activeId && (
          <div className="flex flex-col items-center justify-center min-h-full px-5 sm:px-6 pt-12 lg:pt-10 pb-10 max-w-3xl mx-auto w-full">
            <motion.div initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }} className="mb-5">
              <OrbHero size={76} />
            </motion.div>
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.12, duration: 0.3 }} className="text-center mb-7">
              <h2 className="text-[0.95rem] font-semibold mb-2 tracking-wide" style={{ color: isDark ? "#b4a8ff" : "#1F06AC" }}>
                Hello, {firstName}
              </h2>
              <h3 className="text-[1.6rem] sm:text-[1.95rem] font-bold tracking-[-0.02em] leading-tight mb-3 [text-wrap:balance]" style={{ color: t1 }}>
                {storeContext.loadError
                  ? "I couldn't verify your store connection"
                  : storeContext.connected
                    ? `What do you want to know about ${storeLabel(storeContext)}?`
                    : "How can I help your revenue today?"}
              </h3>
              <p className="text-[0.9rem] max-w-md mx-auto leading-relaxed [text-wrap:pretty]" style={{ color: t2 }}>
                I explain your available store data, investigate findings,
                and suggest next steps for you to review.
              </p>
            </motion.div>

            {/* Data-health states. A confident answer built on an incomplete or
                stale feed misleads the merchant, so say so before they ask. */}
            {storeContext.loaded && !storeContext.loadError && !storeContext.connected && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                style={{ background: "rgba(220,38,38,0.07)", border: "1px solid rgba(220,38,38,0.25)" }}>
                <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#dc2626" }} />
                <div>
                  <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>
                    No store connected
                  </p>
                  <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                    Rev answers from your real Shopify data. Connect a store and finish the
                    first sync before asking about revenue, products or customers.
                  </p>
                </div>
              </motion.div>
            )}

            {storeContext.loaded && storeContext.loadError && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                style={{ background: "rgba(217,119,6,0.08)", border: "1px solid rgba(217,119,6,0.28)" }}>
                <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#d97706" }} />
                <div className="min-w-0 flex-1">
                  <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>
                    Store connection couldn't be verified
                  </p>
                  <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                    This status check failed. It does not mean your Shopify store is disconnected.
                  </p>
                  <button type="button" onClick={() => void loadStoreContext()}
                    className="mt-2 rounded-md text-xs font-semibold underline underline-offset-2"
                    style={{ color: isDark ? "#b4a8ff" : "#1F06AC" }}>
                    Retry connection check
                  </button>
                </div>
              </motion.div>
            )}

            {/* Data status. When the server supplies data health (the shared
                source of truth with Integrations and Rev's answers), routine
                sync, retry and optional-permission states are handled by
                Revluma and disclosed inside the answers they affect; only a
                genuine merchant action gets a prompt. Legacy responses without
                data health keep the previous indicators. */}
            {(() => {
              const action = merchantActionRequired(storeContext);
              if (!storeContext.connected && action?.kind !== "reconnect") return null;
              if (!action) return null;
              const reconnect = action.kind === "reconnect";
              const labels = (action.capabilities || []).map(capabilityLabel);
              return (
                <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                  className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                  style={{ background: "rgba(217,119,6,0.08)", border: "1px solid rgba(217,119,6,0.28)" }}>
                  <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#d97706" }} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>
                      {reconnect ? "Shopify needs you to reconnect" : "Shopify needs your approval"}
                    </p>
                    <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                      {reconnect
                        ? `Shopify no longer accepts Revluma's access to ${storeLabel(storeContext)}, so Rev can only answer from data retrieved before that. Reconnecting restores it; everything else resumes automatically.`
                        : `Rev needs read access to ${labels.join(", ")} to answer questions about it. Revluma asks Shopify only for what is missing and resumes automatically once you approve.`}
                    </p>
                    {authorizationError && (
                      <p className="mt-1 text-[0.72rem]" style={{ color: "#dc2626" }}>{authorizationError}</p>
                    )}
                    {reconnect ? (
                      <Link to="/dashboard/integrations" className="mt-2 inline-block text-xs font-semibold underline underline-offset-2"
                        style={{ color: isDark ? "#b4a8ff" : "#1F06AC" }}>Reconnect in Integrations</Link>
                    ) : (
                      <button type="button" disabled={authorizationStarting}
                        onClick={() => void requestCapabilities(action.capabilities || [])}
                        className="mt-2 rounded-md text-xs font-semibold underline underline-offset-2 disabled:opacity-60"
                        style={{ color: isDark ? "#b4a8ff" : "#1F06AC" }}>
                        {authorizationStarting ? "Opening Shopify…" : "Review and approve in Shopify"}
                      </button>
                    )}
                  </div>
                </motion.div>
              );
            })()}

            {authorizationNotice && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} role="status"
                className="w-full mb-5 flex items-start gap-3 p-3 rounded-xl"
                style={{ background: "rgba(5,150,105,0.07)", border: "1px solid rgba(5,150,105,0.25)" }}>
                <CheckCircle2 size={16} className="mt-0.5 flex-shrink-0" style={{ color: "#059669" }} />
                <p className="text-[0.75rem] leading-snug flex-1" style={{ color: t2 }}>{authorizationNotice}</p>
                <button type="button" aria-label="Dismiss" onClick={() => setAuthorizationNotice(null)}
                  className="text-xs" style={{ color: t2 }}>×</button>
              </motion.div>
            )}

            {storeContext.dataHealth && dataStatusNote(storeContext) && (
              <p className="w-full mb-4 px-1 text-[0.72rem] leading-snug flex items-center gap-1.5" role="status" style={{ color: t2 }}>
                <RefreshCw size={12} className={storeContext.dataHealth.syncing ? "animate-spin" : ""} />
                {dataStatusNote(storeContext)}
              </p>
            )}

            {!storeContext.dataHealth && (<>
            {storeContext.connected && isSyncIncomplete(storeContext) && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                style={{ background: "rgba(217,119,6,0.08)", border: "1px solid rgba(217,119,6,0.28)" }}>
                <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#d97706" }} />
                <div>
                  <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>
                    {storeContext.lastSyncedAt ? "Store sync in progress" : "Initial sync in progress"}
                  </p>
                  <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                    {storeContext.lastSyncedAt
                      ? `${storeLabel(storeContext)} is syncing. Recent changes may not appear until it finishes.`
                      : `${storeLabel(storeContext)} is connected but its first sync has not completed. Answers may be incomplete until it finishes.`}
                  </p>
                </div>
              </motion.div>
            )}

            {isSyncNotStarted(storeContext) && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                style={{ background: "rgba(217,119,6,0.08)", border: "1px solid rgba(217,119,6,0.28)" }}>
                <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#d97706" }} />
                <div>
                  <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>Initial sync hasn’t started</p>
                  <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                    {storeLabel(storeContext)} is connected, but no initial sync is recorded yet. Check setup in Integrations.
                  </p>
                  <Link to="/dashboard/integrations" className="mt-2 inline-block text-xs font-semibold underline underline-offset-2"
                    style={{ color: isDark ? "#b4a8ff" : "#1F06AC" }}>Open Integrations</Link>
                </div>
              </motion.div>
            )}

            {isSyncStatusUnknown(storeContext) && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                style={{ background: "rgba(217,119,6,0.08)", border: "1px solid rgba(217,119,6,0.28)" }}>
                <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#d97706" }} />
                <div>
                  <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>Sync status couldn’t be verified</p>
                  <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                    Your store remains connected, but Rev cannot confirm whether its data is current.
                  </p>
                  <Link to="/dashboard/integrations" className="mt-2 inline-block text-xs font-semibold underline underline-offset-2"
                    style={{ color: isDark ? "#b4a8ff" : "#1F06AC" }}>Review Integrations</Link>
                </div>
              </motion.div>
            )}

            {storeContext.connected && hasSyncFailure(storeContext) && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                style={{ background: "rgba(220,38,38,0.07)", border: "1px solid rgba(220,38,38,0.25)" }}>
                <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#dc2626" }} />
                <div>
                  <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>
                    Store sync needs attention
                  </p>
                  <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                    {storeLabel(storeContext)} is connected, but the latest sync failed or finished with gaps. Some data may be incomplete.
                  </p>
                  <Link to="/dashboard/integrations" className="mt-2 inline-block text-xs font-semibold underline underline-offset-2"
                    style={{ color: isDark ? "#b4a8ff" : "#1F06AC" }}>
                    Review Integrations
                  </Link>
                </div>
              </motion.div>
            )}

            {storeContext.connected && !isSyncIncomplete(storeContext) && hasWebhookGap(storeContext) && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                style={{ background: "rgba(217,119,6,0.08)", border: "1px solid rgba(217,119,6,0.28)" }}>
                <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#d97706" }} />
                <div>
                  <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>
                    Incomplete webhook coverage
                  </p>
                  <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                    {storeContext.webhooksRegistered ?? 0} of {storeContext.webhooksRequired ?? 0} required
                    Shopify webhooks are registered, so recent changes may not appear yet.
                  </p>
                </div>
              </motion.div>
            )}

            {storeContext.connected && !isSyncIncomplete(storeContext) && !hasWebhookGap(storeContext)
              && isSyncStale(storeContext) && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className="w-full mb-5 flex items-start gap-3 p-3.5 rounded-xl"
                style={{ background: "rgba(31,6,172,0.06)", border: `1px solid ${bdr}` }}>
                <AlertCircle size={17} className="mt-0.5 flex-shrink-0" style={{ color: "#1F06AC" }} />
                <div>
                  <p className="text-[0.8rem] font-semibold mb-0.5" style={{ color: t1 }}>
                    Data may be out of date
                  </p>
                  <p className="text-[0.75rem] leading-snug" style={{ color: t2 }}>
                    The last successful sync of {storeLabel(storeContext)} was{" "}
                    {new Date(storeContext.lastSyncedAt as string).toLocaleString()}. Rev discloses
                    freshness with every answer.
                  </p>
                </div>
              </motion.div>
            )}

            </>)}

            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.25 }} className="w-full mb-7">
              <RevCallNotice call={call} isDark={isDark} t2={t2} />
              <InputToolbar {...inputProps} placeholder="Ask me anything about your business..." />
            </motion.div>

            <div className="grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-3 gap-2.5 w-full">
              {STARTERS.map((s, i) => (
                <motion.button key={s.label}
                  initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.28 + i * 0.04, duration: 0.24, ease: "easeOut" }}
                  onClick={() => send(s.sub)}
                  disabled={findingLoading || Boolean(findingError)}
                  className="group flex items-start gap-3 p-3.5 rounded-2xl text-left transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 active:scale-[0.98] disabled:opacity-50"
                  style={{ background: card, border: `1px solid ${bdr}`, boxShadow: isDark ? "none" : "0 1px 2px rgba(16,24,40,0.04)" }}>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                    style={{ background: isDark ? "rgba(180,168,255,0.1)" : "rgba(31,6,172,0.06)" }}>
                    <s.icon size={16} style={{ color: isDark ? "#b4a8ff" : s.color }} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[0.78rem] font-semibold mb-0.5" style={{ color: t1 }}>{s.label}</span>
                    <span className="block text-[0.72rem] leading-snug" style={{ color: t2 }}>{s.sub}</span>
                  </span>
                </motion.button>
              ))}
            </div>
          </div>
        )}

        {/* Message thread */}
        {showThread && !convLoading && !convNotFound && !convError && (
          <div className="w-full max-w-3xl mx-auto px-4 sm:px-6 pt-14 pb-6 lg:pt-8">
            {messagesMore && <p role="status" className="mt-3 text-xs" style={{ color: t2 }}>Showing the most recent messages.</p>}
            <LoadMore available={messagesMore} loading={messagesMoreLoading} error={messagesMoreError} onLoad={() => activeId && void loadConversation(activeId, true)} label="Load older messages" />
            {!hasMessages && call.transcript.length === 0 && (
              <div className="flex flex-col items-center gap-3 py-16 text-center" data-rev-live-empty="">
                <span className="flex h-12 w-12 items-center justify-center rounded-full"
                  style={{ background: isDark ? "rgba(180,168,255,0.1)" : "rgba(43,19,207,0.06)" }}>
                  <AudioLines size={20} aria-hidden="true" style={{ color: isDark ? "#B4A8FF" : "#2B13CF" }} />
                </span>
                <p className="m-0 text-[0.95rem] font-semibold" style={{ color: t1 }}>Talk to Rev</p>
                <p className="m-0 max-w-sm text-[0.84rem] leading-relaxed" style={{ color: t2 }}>
                  Ask out loud about sales, orders, products or customers. Rev answers by voice and puts the full answer here.
                </p>
              </div>
            )}
            {timeline.map(item => item.kind === "transcript" ? (
              <RevLiveTranscriptLine key={item.key} entry={item.entry} isDark={isDark} t1={t1} t2={t2} />
            ) : ((msg: Message) => (
              <Bubble key={msg.id} msg={msg} onCopy={copy}
                latest={msg.id === latestRevId}
                actionsDisabled={thinking}
                onRetry={() => void handleRetry(msg)} onSend={send}
                retryLabel={msg.hasError || msg.cancelled ? "Try again" : "Ask again"}
                onOpenEvidence={(messageId) => setEvidenceFor(current => (current === messageId ? null : messageId))}
                evidenceOpen={evidenceFor === msg.id}
                onFeedback={submitFeedback}
                speechSupported={speechSupported}
                speaking={speakingId === msg.id}
                onReadAloud={toggleReadAloud}
                isDark={isDark} t1={t1} t2={t2} />
            ))(item.message))}
            {danglingUserTurn && (
              <div role="status" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
                padding: "10px 12px", borderRadius: 12, marginTop: 12,
                background: isDark ? "rgba(255,255,255,0.04)" : "#F9FAFB",
                border: `1px solid ${isDark ? "rgba(255,255,255,0.08)" : "#EAECF0"}` }}>
                <span style={{ fontSize: "0.82rem", color: t2 }}>Rev didn’t answer this question yet.</span>
                <button onClick={retryDanglingTurn}
                  style={{ display: "inline-flex", alignItems: "center", gap: 5,
                    padding: "5px 12px", borderRadius: 999, fontSize: "0.76rem", fontWeight: 600,
                    background: "rgba(31,6,172,0.08)", color: isDark ? "#b4a8ff" : "#1F06AC",
                    border: "1px solid rgba(31,6,172,0.2)", cursor: "pointer", fontFamily: "inherit" }}>
                  <RefreshCcw size={11} />Generate response
                </button>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </div>
      <JumpToLatest visible={showJumpToLatest} onClick={jumpToLatest} dark={isDark} />
      </div>

      {/* Sticky input — active conversation */}
      {(showThread || activeId) && !convLoading && !convNotFound && !convError && (
        <div className="rev-composer-dock relative z-10 shrink-0 px-4 sm:px-6 pb-3 pt-3 -mt-6">
          <div className="max-w-3xl mx-auto">
            <RevCallNotice call={call} isDark={isDark} t2={t2} />
            {call.inCall
              ? <RevLiveCallBar call={call} isDark={isDark} card={card} border={bdr} t1={t1} t2={t2} />
              : <InputToolbar {...inputProps} placeholder="Ask Rev anything..." disabled={thinking || findingLoading || Boolean(findingError)} />}
            <p className="text-center text-[0.66rem] mt-2" style={{ color: t4 }}>
              Rev reads your store data and never changes it. Check key numbers in Evidence.
            </p>
          </div>
        </div>
      )}

      </div>
      <AnimatePresence>
        {call.inCall && call.view === "full" && <RevLiveCallStage key="rev-live-stage" call={call} isDark={isDark} />}
      </AnimatePresence>
      {/* The single history drawer, at every viewport width, opened from the
          top-right toggle. It must be a Radix ModalSurface, not a bare
          positioned div: the dialog primitive is what aria-hides the workspace
          behind it, so nothing behind the drawer stays reachable while open. Escape and focus restoration come from the same layer,
          which is what lets a rename/delete dialog open on top of the drawer and
          return focus to the row that launched it. */}
      {createPortal(
        <AnimatePresence>
          {menuOpen && (
            <motion.div className="fixed inset-0 z-[170] flex justify-end" role="presentation">
              <motion.div className="absolute inset-0"
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                style={{ background: "rgba(12,10,29,0.32)", backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" }}
                onClick={() => setMenuOpen(false)} />
              <ModalSurface onClose={() => setMenuOpen(false)} aria-label="Conversation history"
                role="dialog" aria-modal="true"
                initial={{ x: "calc(100% + 24px)", opacity: 0.6 }} animate={{ x: 0, opacity: 1 }} exit={{ x: "calc(100% + 24px)", opacity: 0.6 }}
                transition={{ type: "spring", stiffness: 380, damping: 38 }}
                className="relative z-10 m-2 h-[calc(100%-16px)] w-[min(400px,calc(100vw-16px))] max-w-full overflow-hidden rounded-[24px] border sm:m-3 sm:h-[calc(100%-24px)]"
                style={{ borderColor: isDark ? "#262626" : "#E8E6E1", boxShadow: isDark ? "0 24px 60px -20px rgba(0,0,0,0.75)" : "0 24px 60px -24px rgba(12,10,29,0.35), 0 4px 12px -6px rgba(12,10,29,0.12)" }}>
                <ConversationHistoryList onClose={() => setMenuOpen(false)}
                  conversations={conversations} activeId={activeId}
                  loading={historyLoading} error={historyError}
                  onRetry={() => void loadConversations()}
                  query={searchQuery} onQuery={changeSearch}
                  onNew={newChat} onSelect={openConversation}
                  onRename={(id, trigger) => { dialogReturnRef.current = trigger; renameConv(id); }}
                  onDelete={(id, trigger) => { dialogReturnRef.current = trigger; setDeleteConfirmId(id); }}
                  pagination={<LoadMore available={historyMore} loading={historyMoreLoading} error={historyMoreError} onLoad={() => void loadConversations(undefined, true)} label="Load more conversations" />}
                  isDark={isDark} />
              </ModalSurface>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Evidence drawer — verified facts, calculations and limits for one turn. */}
      {createPortal(
        <AnimatePresence>
          {(() => {
            const message = messages.find(entry => entry.id === evidenceFor);
            const open = Boolean(message?.payload);
            return open && message?.payload ? (
              <motion.div key="rev-evidence" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                className="fixed inset-0 z-[180] flex justify-end">
                <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.35)" }}
                  onClick={() => setEvidenceFor(null)} />
                <ModalSurface onClose={() => setEvidenceFor(null)}
                  initial={{ x: 32, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 32, opacity: 0 }}
                  transition={{ duration: 0.18 }}
                  role="dialog" aria-modal="true" aria-label="Investigation evidence"
                  className="relative h-full w-full max-w-[460px] shadow-2xl overflow-hidden"
                  style={{ background: card, borderLeft: `1px solid ${bdr}` }}>
                  <EvidencePanel
                    key={`${message.id}:${focusedEvidenceId ?? "all"}`}
                    focusEvidenceId={focusedEvidenceId}
                    evidence={message.payload.evidence}
                    facts={message.payload.facts}
                    comparisonFacts={message.payload.comparison_facts}
                    hypotheses={message.payload.hypotheses}
                    unknowns={message.payload.unknowns}
                    recommendations={message.payload.recommendations}
                    dark={isDark}
                    asSheet
                    onClose={() => { setEvidenceFor(null); setFocusedEvidenceId(null); }}
                  />
                </ModalSurface>
              </motion.div>
            ) : null;
          })()}
        </AnimatePresence>,
        document.body
      )}

      {/* Rename dialog uses the same viewport-centered mobile UX as deletion. */}
      {createPortal(
        <AnimatePresence>
          {renameModalId && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="fixed inset-0 z-[200] flex items-center justify-center p-4">
              <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.5)" }}
                onClick={() => { if (renameStatus === "idle") setRenameModalId(null); }} />
              <ModalSurface returnFocusTo={dialogReturnRef.current} onClose={() => { if (renameStatus === "idle") setRenameModalId(null); }} initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                transition={{ duration: 0.15 }}
                role="dialog" aria-modal="true" aria-labelledby="rev-rename-title"
                className="relative z-10 w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl p-6 shadow-2xl"
                style={{ background: card, border: `1px solid ${bdr}` }}>
                <p id="rev-rename-title" className="text-[0.9rem] font-bold mb-4" style={{ color: t1 }}>Rename conversation</p>
                <form onSubmit={e => { e.preventDefault(); void submitRename(); }}>
                  <input autoFocus value={renameValue} disabled={renameStatus !== "idle"}
                    onChange={e => setRenameValue(e.target.value)}
                    onKeyDown={e => { if (e.key === "Escape" && renameStatus === "idle") setRenameModalId(null); }}
                    maxLength={100} aria-label="Conversation name"
                    className="w-full rounded-xl px-4 py-2.5 text-[0.88rem] outline-none mb-4 disabled:opacity-60"
                    style={{ background: isDark ? "#1f1f1f" : "#f3f4f6", color: t1, border: `1px solid ${bdr}` }}
                    placeholder="Conversation name" />
                  {renameError && <p role="alert" className="text-[0.78rem] mb-3 text-red-500">{renameError}</p>}
                  <div className="flex gap-2 justify-end">
                    <button type="button" disabled={renameStatus !== "idle"}
                      onClick={() => setRenameModalId(null)}
                      className="min-h-11 px-4 py-2 rounded-xl text-[0.82rem] font-medium disabled:opacity-50"
                      style={{ color: t2, background: isDark ? "#1f1f1f" : "#f3f4f6", fontFamily: "inherit" }}>
                      Cancel
                    </button>
                    <button type="submit" disabled={!renameValue.trim() || renameStatus !== "idle"}
                      className="min-w-[100px] min-h-11 px-4 py-2 rounded-xl text-[0.82rem] font-bold text-white flex items-center justify-center gap-2 disabled:cursor-wait"
                      style={{ background: renameStatus === "idle" ? "#1F06AC" : renameStatus === "saved" ? "#16a34a" : "#9ca3af", fontFamily: "inherit" }}>
                      {renameStatus === "saving" ? <><RefreshCw size={14} className="animate-spin" />Saving...</> : renameStatus === "saved" ? "Saved ✓" : "Save"}
                    </button>
                  </div>
                </form>
              </ModalSurface>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Delete confirmation is portaled to the viewport to avoid transformed sidebar offsets on mobile. */}
      {createPortal(
        <AnimatePresence>
          {deleteConfirmId && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="fixed inset-0 z-[200] flex items-center justify-center p-4"
              role="presentation">
              <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.5)" }}
                onClick={() => { if (!deletingConvId) { setDeleteConfirmId(null); setDeleteError(null); } }} />
              <ModalSurface hasDescription returnFocusTo={dialogReturnRef.current} onClose={() => { if (!deletingConvId) setDeleteConfirmId(null); }} initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                transition={{ duration: 0.15 }}
                role="alertdialog" aria-modal="true" aria-labelledby="rev-delete-title"
                className="relative z-10 w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl p-6 shadow-2xl"
                style={{ background: card, border: `1px solid ${bdr}` }}>
                <p id="rev-delete-title" className="text-[0.9rem] font-bold mb-2" style={{ color: t1 }}>Delete conversation?</p>
                <DialogPrimitive.Description className="text-[0.82rem] mb-6" style={{ color: t2 }}>
                  This conversation will be permanently deleted and cannot be recovered.
                </DialogPrimitive.Description>
                {deleteError && <p role="alert" className="text-[0.78rem] mb-3 text-red-500">{deleteError}</p>}
                <div className="flex gap-2 justify-end">
                  <button type="button" disabled={!!deletingConvId}
                    onClick={() => { setDeleteConfirmId(null); setDeleteError(null); }}
                    className="min-h-11 px-4 py-2 rounded-xl text-[0.82rem] font-medium disabled:opacity-50"
                    style={{ color: t2, background: isDark ? "#1f1f1f" : "#f3f4f6", fontFamily: "inherit" }}>
                    Cancel
                  </button>
                  <button type="button" disabled={!!deletingConvId}
                    onClick={() => deleteConv(deleteConfirmId)}
                    className="min-w-[98px] min-h-11 px-4 py-2 rounded-xl text-[0.82rem] font-bold text-white flex items-center justify-center gap-2 disabled:cursor-wait"
                    style={{ background: deletingConvId ? "#9ca3af" : "#dc2626", fontFamily: "inherit" }}>
                    {deletingConvId ? <><RefreshCw size={14} className="animate-spin" />Deleting...</> : "Delete"}
                  </button>
                </div>
              </ModalSurface>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {copyError && <p role="alert" className="fixed bottom-6 left-4 right-4 z-50 rounded-xl border p-3 text-sm" style={{ background: card, color: t1 }}>{copyError}</p>}
      {/* Copy toast */}
        {copied && (
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            role="status" className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2 rounded-full text-[0.8rem] shadow-lg"
            style={{ background: card, border: `1px solid ${bdr}`, color: t1 }}>
            <Copy size={12} />Copied
          </motion.div>
        )}
      {/* Canonical accessible status region (Task 224 §8). Holds a single message
          so announcements are never duplicated; polite for ordinary transitions,
          assertive only for urgent session/permission failures. Rendered only while
          the workspace owns focus: when a modal/dialog is open it is the active
          context, the background must not announce behind it, and a live region in
          the background would defeat the modal's aria-modal scoping. Every
          conversation announcement fires in the workspace (loading, submission,
          acceptance, completion, handoff, recovery) — never during a modal
          interaction — so this never drops one. */}
      {!(menuOpen || evidenceFor !== null || renameModalId !== null || deleteConfirmId !== null) && (
        <div role={announcement?.assertive ? "alert" : "status"}
          className="sr-only" data-testid="rev-status-region">{announcement?.text ?? ""}</div>
      )}
    </div>
    </MotionConfig>
  );
}
