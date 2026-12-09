// Rev Intelligence — cold-start readiness.
//
// Rev's reasoning service runs on Render's free plan, which spins it down after
// 15 idle minutes. Coming back from that costs up to ~90 seconds, and before
// this module the merchant got no explanation for it: the page looked idle, the
// composer accepted a question, and then nothing happened for a minute.
//
// Two halves, both here so they can be tested without a running backend:
//
//   1. `fetchRevReadiness()` — asked once when the Rev workspace opens. The
//      backend answers ready / waking / sleeping / always_on and, when it is
//      sleeping, starts the wake itself. Nothing here ever probes Python: a
//      page load must not keep a free-plan service awake around the clock.
//
//   2. `warmingNotice()` — the copy for the one cold-start state the UI shows.
//      The wording avoids a countdown on purpose. Nobody knows how long Render
//      will take, so the UI says what is happening and that the question is
//      safe, never "ready in 30s".

import api from "@/lib/api";

export type RevReadinessState = "ready" | "waking" | "sleeping" | "always_on" | "unknown";

export interface RevReadiness {
  state: RevReadinessState;
  onDemand: boolean;
  knownAwake: boolean;
  lastContactAt: string | null;
}

export const UNKNOWN_READINESS: RevReadiness = {
  state: "unknown",
  onDemand: false,
  knownAwake: false,
  lastContactAt: null,
};

function stateValue(value: unknown): RevReadinessState {
  return value === "ready" || value === "waking" || value === "sleeping" || value === "always_on"
    ? value
    : "unknown";
}

/**
 * Normalise the readiness payload. Exported so the mapping (snake_case wire ->
 * camelCase state) is pinned by tests rather than inferred at each call site.
 */
export function readinessFromResponse(data: unknown): RevReadiness {
  if (!data || typeof data !== "object") return UNKNOWN_READINESS;
  const record = data as Record<string, unknown>;
  return {
    state: stateValue(record.state),
    onDemand: record.on_demand === true,
    knownAwake: record.known_awake === true,
    lastContactAt: typeof record.last_contact_at === "string" ? record.last_contact_at : null,
  };
}

/**
 * One read of the current Rev readiness. Never throws: a workspace that cannot
 * tell whether Python is warm should behave exactly as it did before this
 * feature existed (no banner, normal spinner), not show an error.
 */
export async function fetchRevReadiness(signal?: AbortSignal): Promise<RevReadiness> {
  try {
    const response = await api.get<{ success: boolean; data: unknown }>(
      "/rev/readiness",
      undefined,
      signal ? { signal } : undefined,
    );
    if (response?.data?.success !== true) return UNKNOWN_READINESS;
    return readinessFromResponse(response.data.data);
  } catch {
    return UNKNOWN_READINESS;
  }
}

/** True when opening Rev is a reasonable moment to tell the merchant about a wake. */
export function isColdStart(readiness: RevReadiness): boolean {
  return readiness.state === "sleeping" || readiness.state === "waking";
}

/** Settled by the stream's `warming` frame: the wait is happening now, for this turn. */
export interface WarmingState {
  reason: string;
  /** Upper bound the server will wait for Python, when it reported one. */
  expectedMaxMs: number | null;
}

export function warmingFromEvent(data: unknown): WarmingState {
  const record = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const max = typeof record.expected_max_ms === "number" && Number.isFinite(record.expected_max_ms)
    ? record.expected_max_ms
    : null;
  return {
    reason: typeof record.reason === "string" && record.reason ? record.reason : "python_cold_start",
    expectedMaxMs: max,
  };
}

/** The one line the workspace shows while the reasoning service wakes. */
export const WAKING_REV_LABEL = "Waking Rev Intelligence…";

/**
 * Secondary line. It explains the pause and reassures that nothing is lost.
 * Deliberately no number: a fake ETA is worse than no ETA when the wait is a
 * hosting cold start the server cannot predict.
 */
export const WAKING_REV_DETAIL =
  "The reasoning service sleeps when idle to keep costs down. This first question can take up to a minute. Your question is already saved";

/** Shown when the wake has clearly outlived its own upper bound. */
export const WAKING_REV_OVERDUE =
  "Still waking. You can leave this page; your question stays in this conversation and Rev will answer it when the service is up.";

/**
 * True once the wait has passed the server's own upper bound (plus a small
 * grace), which is the honest moment to stop implying it will be quick.
 */
export function isWarmingOverdue(warming: WarmingState, elapsedMs: number): boolean {
  const bound = warming.expectedMaxMs ?? 90_000;
  return elapsedMs > bound + 15_000;
}
