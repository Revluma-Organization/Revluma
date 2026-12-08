import { storedOrganizationId, notifySessionTokenChanged, currentSessionGeneration, assertCurrentSession } from '@/lib/auth/organization';
// src/lib/api.ts
// Centralized HTTP client for the entire Revluma frontend.
// No component ever calls raw fetch() — all requests go through api.get/post/put/delete.

import {
  broadcastLogout,
  clearAuthStorage,
  getAccessToken,
  redirectToLogin,
} from "@/lib/auth/session";
import { queryClient } from "@/lib/queryClient";
import {
  SUPPORT_READ_ONLY_MESSAGE,
  endSupportSession,
  getSupportSession,
  isSupportTab,
} from "@/lib/support/supportMode";
import { recordApiAction, reportApiFailure } from "@/lib/telemetry/activity";
import { announceSubscriptionBlock } from "@/hooks/useSubscriptionState";
import { isShopifyEmbedded, requestShopifySessionExchange } from "@/lib/shopify/appBridge";

/** Read by the sign-in page to explain why the user landed there. */
export const SIGN_OUT_REASON_KEY = "revluma_signout_reason";

export function handleUnauthorized(reason?: "session_revoked"): void {
  if (isSupportTab()) {
    // The support view was revoked, expired or switched off by the merchant.
    endSupportSession("revoked");
    try {
      queryClient.clear();
    } catch {
      // ignore
    }
    return;
  }
  clearAuthStorage();
  try {
    queryClient.clear();
  } catch {
    // Query cache may be unavailable during a very early authentication failure.
  }
  if (reason) {
    try {
      sessionStorage.setItem(SIGN_OUT_REASON_KEY, reason);
    } catch {
      // Storage can be unavailable (private mode); the redirect still happens.
    }
  }
  broadcastLogout();
  if (isShopifyEmbedded()) return;
  redirectToLogin(true);
}

/** Machine-readable `code` from a JSON error body, without consuming it. */
async function errorCodeOf(response: Response): Promise<string | null> {
  try {
    const body = (await response.clone().json()) as { code?: unknown } | null;
    return typeof body?.code === "string" ? body.code : null;
  } catch {
    return null;
  }
}

/** Sanitised request correlation: never include merchant payloads in telemetry. */
export function createRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `rv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface ApiResponse<T = unknown> {
  data: T;
  status: number;
  ok: boolean;
  correlationId: string;
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  /** Raw Retry-After header (delta-seconds or HTTP-date), when the server sent one. */
  retryAfter: string | null;
  correlationId: string | null;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.retryAfter = null;
    this.correlationId = null;
  }
}

export interface RequestOptions {
  /** Explicit short-lived challenge token, used only for 2FA verification. */
  accessToken?: string;
  params?: Record<string, unknown>;
  body?: unknown;
  /** When true, 401 does not purge session / redirect (used by logout + refresh). */
  skipAuthRedirect?: boolean;
  /** Allows page/store changes to cancel obsolete read requests. */
  signal?: AbortSignal;
  /** Bounded transport time; caller cancellation remains distinct from timeout. */
  timeoutMs?: number;
  /** Stable request identifier for server-side diagnostics (never a secret). */
  requestId?: string;
}

/**
 * Resolve API base URL.
 * Prefer VITE_API_URL. Always ensure `/api/v1` suffix so paths like `/auth/logout`
 * hit `POST /api/v1/auth/logout` on the Express backend.
 */
export function resolveApiBaseUrl(rawValue: string | undefined, production = import.meta.env.PROD): string {
  const raw = rawValue?.trim() || (production ? "" : "http://localhost:8000/api/v1");
  if (!raw) throw new Error("VITE_API_URL is required for a production build.");
  const normalized = raw.replace(/\/+$/, "");
  const base = normalized.endsWith("/api/v1") ? normalized : `${normalized}/api/v1`;
  const parsed = new URL(base);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (production && (parsed.protocol !== "https:" || local)) {
    throw new Error("Production API URL must use HTTPS and cannot target a local service.");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("API URL must use HTTP or HTTPS.");
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("API URL cannot contain credentials, query parameters or fragments.");
  return base;
}

function resolveBaseUrl(): string {
  return resolveApiBaseUrl(import.meta.env.VITE_API_URL as string | undefined);
}

const BASE_URL = resolveBaseUrl();

/** Base URL for callers that must build a custom request (e.g. SSE streaming). */
export function getApiBaseUrl(): string {
  return BASE_URL;
}

/**
 * Resolve an access token for a streaming fetch, performing the same preflight
 * refresh as the JSON client so a long-lived page does not open a stream with
 * an expired token.
 */
export async function getStreamingAuthHeaders(): Promise<Record<string, string>> {
  if (isSupportTab()) {
    const support = getSupportSession();
    if (!support) throw new ApiError(401, "This support view has ended.");
    return { Authorization: `Bearer ${support.token}` };
  }
  const generation = currentSessionGeneration();
  assertCurrentSession(generation);
  const token = getAccessToken();
  if (token && isAccessTokenExpiring(token)) {
    const outcome = await renewSession(generation);
    if (outcome === "ended") {
      handleUnauthorized();
      throw new ApiError(401, "Session expired – please sign in again");
    }
    if (outcome === "unavailable") throw sessionUnavailableError();
  }
  assertCurrentSession(generation);
  const current = getAccessToken();
  return current ? { Authorization: `Bearer ${current}` } : {};
}

function updateStoredAccessToken(accessToken: string): void {
  for (const storage of [localStorage, sessionStorage]) {
    try {
      const raw = storage.getItem("rv-auth");
      if (!raw) continue;
      const parsed = JSON.parse(raw) as {
        state?: Record<string, unknown>;
        version?: number;
      };
      if (!parsed.state) continue;
      parsed.state.csrfToken = accessToken;
      parsed.state.accessToken = accessToken;
      storage.setItem("rv-auth", JSON.stringify(parsed));
    } catch {
      // ignore
    }
  }
}

const TOKEN_REFRESH_LEEWAY_MS = 60_000;

/** Expiry of an access token in epoch milliseconds, or null when unreadable. */
function accessTokenExpiry(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(normalized)) as { exp?: unknown };
    return typeof claims.exp === "number" ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Inspect only JWT expiry metadata; signature validation remains server-side. */
function isAccessTokenExpiring(token: string): boolean {
  const expiry = accessTokenExpiry(token);
  return expiry === null || expiry <= Date.now() + TOKEN_REFRESH_LEEWAY_MS;
}

/**
 * What a refresh attempt established.
 *  - refreshed:   a usable access token is in storage.
 *  - ended:       the server confirmed the session is over (sign in again).
 *  - unavailable: no verdict (offline, timeout, cold start, 5xx, rate limit).
 *                 The session is kept: a phone waking from sleep or a backend
 *                 that is still starting must never sign the merchant out.
 *  - superseded:  the session changed locally while the refresh ran.
 */
export type RefreshOutcome =
  | { status: "refreshed"; token: string }
  | { status: "ended" }
  | { status: "unavailable" }
  | { status: "superseded" };

let refreshInFlight: Promise<RefreshOutcome> | null = null;

const REFRESH_RACE_RETRY_DELAY_MS = 400;
/** Long enough for a sleeping free-tier backend to finish starting. */
const REFRESH_ATTEMPT_TIMEOUT_MS = 25_000;
/** Pauses before the second and third attempts of one refresh. */
const REFRESH_RETRY_DELAYS_MS = [1_000, 3_000];
/** Longest wait for the tab to be visible and online before a retry. */
const REFRESH_NETWORK_WAIT_MS = 60_000;

/** Only these refresh answers mean the session is over. */
const REFRESH_ENDED_STATUSES = new Set([400, 401, 403]);

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/**
 * iOS Safari freezes background tabs and fails requests issued in the first
 * moments after the phone wakes. Retries wait until the page is visible and
 * the device reports a connection (bounded, so a request never hangs).
 */
function waitForUsableNetwork(maxWaitMs = REFRESH_NETWORK_WAIT_MS): Promise<void> {
  if (typeof document === "undefined" || typeof window === "undefined") return Promise.resolve();
  const usable = () => document.visibilityState !== "hidden" &&
    (typeof navigator === "undefined" || navigator.onLine !== false);
  if (usable()) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      globalThis.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
      resolve();
    };
    const check = () => { if (usable()) finish(); };
    const timer = globalThis.setTimeout(finish, maxWaitMs);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
  });
}

// The refresh token is only ever the HttpOnly cookie (scoped to /api/v1/auth);
// the API refuses a token in the body. Resolves null when no response arrived.
async function postRefresh(): Promise<Response | null> {
  const transport = requestAbort(undefined, REFRESH_ATTEMPT_TIMEOUT_MS);
  try {
    return await fetch(`${BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include", // Sends the HttpOnly cookie automatically
      body: JSON.stringify({ organization_id: storedOrganizationId() }),
      signal: transport.signal,
    });
  } catch {
    return null;
  } finally {
    transport.clear();
  }
}

type RefreshVerdict = { status: "refreshed"; token: string } | { status: "ended" } | { status: "unavailable" };

async function readRefreshResponse(response: Response | null): Promise<RefreshVerdict> {
  if (!response) return { status: "unavailable" };
  if (response.ok) {
    try {
      const payload = (await response.json()) as { data?: { access_token?: string }; accessToken?: string };
      const token = payload?.data?.access_token ?? payload?.accessToken ?? null;
      return token ? { status: "refreshed", token } : { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    }
  }
  // A token rotated a moment ago by another tab is a race the next attempt
  // resolves; the server itself ends the session if it really was reused.
  if ((await errorCodeOf(response)) === "REFRESH_ALREADY_ROTATED") return { status: "unavailable" };
  return REFRESH_ENDED_STATUSES.has(response.status) ? { status: "ended" } : { status: "unavailable" };
}

async function performTokenRefresh(): Promise<RefreshOutcome> {
  const generation = currentSessionGeneration();
  const originalToken = getAccessToken();
  // Another tab (sharing the cookie and storage) may already have refreshed.
  const newerTokenFromStorage = (): string | null => {
    const current = getAccessToken();
    return current && current !== originalToken && !isAccessTokenExpiring(current) ? current : null;
  };

  for (let attempt = 0; attempt <= REFRESH_RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      await wait(REFRESH_RETRY_DELAYS_MS[attempt - 1]);
      await waitForUsableNetwork();
    }
    assertCurrentSession(generation);
    const adopted = newerTokenFromStorage();
    if (adopted) return { status: "refreshed", token: adopted };

    let response = await postRefresh();
    assertCurrentSession(generation);

    if (response && !response.ok && (await errorCodeOf(response)) === "REFRESH_ALREADY_ROTATED") {
      await wait(REFRESH_RACE_RETRY_DELAY_MS);
      assertCurrentSession(generation);
      const fromOtherTab = newerTokenFromStorage();
      if (fromOtherTab) return { status: "refreshed", token: fromOtherTab };
      response = await postRefresh();
      assertCurrentSession(generation);
    }

    const verdict = await readRefreshResponse(response);
    assertCurrentSession(generation);
    if (verdict.status === "ended") {
      if (isShopifyEmbedded()) {
        const exchanged = await requestShopifySessionExchange(BASE_URL);
        assertCurrentSession(generation);
        if (exchanged?.access_token) {
          updateStoredAccessToken(exchanged.access_token);
          notifySessionTokenChanged(exchanged.access_token);
          return { status: "refreshed", token: exchanged.access_token };
        }
      }
      return verdict;
    }
    if (verdict.status === "refreshed") {
      const current = getAccessToken();
      if (!current) return { status: "superseded" };
      // Storage moved on while this refresh ran: keep the newer credential.
      if (current !== originalToken) return { status: "refreshed", token: current };
      updateStoredAccessToken(verdict.token);
      notifySessionTokenChanged(verdict.token);
      return verdict;
    }
  }
  return { status: "unavailable" };
}

/**
 * Share one refresh across simultaneous callers (refresh tokens rotate on use).
 * Never rejects: a session change while it ran resolves as `superseded`.
 */
function refreshAccessToken(): Promise<RefreshOutcome> {
  if (!refreshInFlight) {
    const generation = currentSessionGeneration();
    refreshInFlight = performTokenRefresh()
      .catch((): RefreshOutcome => (
        generation !== currentSessionGeneration() ? { status: "superseded" } : { status: "unavailable" }
      ))
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

/**
 * Renew the session for a caller bound to `generation`. Throws the usual
 * "Session changed" error when that caller's session was replaced.
 */
async function renewSession(generation: number): Promise<"refreshed" | "ended" | "unavailable"> {
  for (let round = 0; round < 2; round++) {
    const outcome = await refreshAccessToken();
    assertCurrentSession(generation);
    if (outcome.status !== "superseded") return outcome.status;
  }
  return "unavailable";
}

const SESSION_UNAVAILABLE_MESSAGE =
  "We couldn't reach Revluma to renew your session. You're still signed in; check your connection and try again.";

function sessionUnavailableError(): ApiError {
  return new ApiError(0, SESSION_UNAVAILABLE_MESSAGE);
}

/** Lead time before expiry at which an open tab renews its access token. */
const PROACTIVE_REFRESH_LEAD_MS = 2 * 60_000;
const PROACTIVE_RETRY_BASE_MS = 30_000;
const PROACTIVE_RETRY_MAX_MS = 5 * 60_000;

/**
 * Keep the access token fresh while the dashboard is open, and renew it the
 * moment a suspended tab comes back (iOS Safari freezes timers in the
 * background, so visibility, focus, pageshow and online all re-check).
 * Only a confirmed end of session signs the merchant out. Returns a cleanup.
 */
export function startSessionKeepAlive(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  // Support views never refresh: they end when their grant ends.
  if (isSupportTab()) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running = false;
  let failures = 0;

  const schedule = (delayOverride?: number) => {
    globalThis.clearTimeout(timer);
    if (stopped) return;
    const token = getAccessToken();
    const expiry = token ? accessTokenExpiry(token) : null;
    if (expiry === null) return;
    const delay = delayOverride ?? Math.max(5_000, expiry - Date.now() - PROACTIVE_REFRESH_LEAD_MS);
    // Browsers overflow above ~24.8 days; tokens here live for minutes.
    timer = globalThis.setTimeout(() => { void renewIfDue(); }, Math.min(delay, 2 ** 31 - 1));
  };

  const renewIfDue = async () => {
    if (stopped || running) return;
    if (document.visibilityState === "hidden") return; // Re-checked when visible.
    const token = getAccessToken();
    const expiry = token ? accessTokenExpiry(token) : null;
    if (expiry === null) return;
    if (expiry - Date.now() > PROACTIVE_REFRESH_LEAD_MS) { schedule(); return; }
    running = true;
    const generation = currentSessionGeneration();
    try {
      const outcome = await renewSession(generation);
      if (stopped) return;
      if (outcome === "ended") { handleUnauthorized(); return; }
      if (outcome === "unavailable") {
        failures += 1;
        schedule(Math.min(PROACTIVE_RETRY_BASE_MS * 2 ** (failures - 1), PROACTIVE_RETRY_MAX_MS));
        return;
      }
      failures = 0;
    } catch {
      // The session changed while renewing; schedule for the current one.
    } finally {
      running = false;
    }
    schedule();
  };

  const onVisibility = () => { if (document.visibilityState === "visible") void renewIfDue(); };
  const onWake = () => { void renewIfDue(); };
  const onStorage = (event: StorageEvent) => { if (event.key === "rv-auth" || event.key === null) schedule(); };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", onWake);
  window.addEventListener("pageshow", onWake);
  window.addEventListener("online", onWake);
  window.addEventListener("storage", onStorage);
  schedule();

  return () => {
    stopped = true;
    globalThis.clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("focus", onWake);
    window.removeEventListener("pageshow", onWake);
    window.removeEventListener("online", onWake);
    window.removeEventListener("storage", onStorage);
  };
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

function requestAbort(signal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = globalThis.setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, timeoutMs));
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    clear: () => { globalThis.clearTimeout(timer); signal?.removeEventListener("abort", abort); },
  };
}

async function request<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  options: RequestOptions = {},
  isRetry = false,
): Promise<ApiResponse<T>> {
  const generation = currentSessionGeneration();
  assertCurrentSession(generation);
  const supportTab = isSupportTab();
  if (supportTab) {
    // Read-only: refuse changes before they leave the browser (the API
    // refuses them as well). Sign-out from a support view only closes it.
    if (method !== "GET") {
      if (/^\/?auth\/logout/.test(path)) endSupportSession("ended");
      throw new ApiError(403, SUPPORT_READ_ONLY_MESSAGE, { code: "SUPPORT_READ_ONLY" });
    }
    if (!getSupportSession()) throw new ApiError(401, "This support view has ended.");
  }
  const url = new URL(
    path.startsWith("/") ? `${BASE_URL}${path}` : `${BASE_URL}/${path}`,
  );

  if (options.params) {
    Object.entries(options.params).forEach(([k, v]) => {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    });
  }

    // Detect if the body is a file upload (FormData)
  const isFormData = options.body instanceof FormData;

  const correlationId = options.requestId ?? createRequestId();
  const headers: Record<string, string> = { "X-Request-ID": correlationId };

  // Avoid a needless CORS preflight on bodyless reads and let multipart fetch
  // generate its own boundary.
  if (!isFormData && options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  // Preflight refresh prevents avoidable 401s when opening a dashboard with a
  // previously persisted, expired JWT. Concurrent requests share one refresh.
  if (!supportTab && !isRetry && !options.skipAuthRedirect && !options.accessToken) {
    if (refreshInFlight) await refreshInFlight;
    assertCurrentSession(generation);
    const currentToken = getAccessToken();
    if (currentToken && isAccessTokenExpiring(currentToken)) {
      const outcome = await renewSession(generation);
      if (outcome === "ended") {
        handleUnauthorized();
        throw new ApiError(401, "Session expired – please sign in again");
      }
      // Offline, timed out or the API is starting: keep the session and let
      // the caller retry instead of signing the merchant out.
      if (outcome === "unavailable") throw sessionUnavailableError();
    }
  }
  assertCurrentSession(generation);
  const token = options.accessToken || getAccessToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response: Response;
  const transport = requestAbort(options.signal, options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  try {
    response = await fetch(url.toString(), {
      method,
      headers,
      // A support view never sends the person's own session cookies.
      credentials: supportTab ? "omit" : "include",
      signal: transport.signal,
      body: isFormData
        ? (options.body as FormData)
        : (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });
  } catch (networkError) {
    if (transport.timedOut()) {
      reportApiFailure({ method, path, status: 0, requestId: correlationId, message: "timeout" });
      throw new ApiError(0, "The request timed out. Please try again.");
    }
    if (options.signal?.aborted || (networkError as Error)?.name === "AbortError") {
      throw new ApiError(0, "The request was cancelled.");
    }
    reportApiFailure({ method, path, status: 0, requestId: correlationId, message: "network" });
    throw new ApiError(0, "The service could not be reached. Check your connection and try again.");
  } finally {
    transport.clear();
  }

  assertCurrentSession(generation);
  if (supportTab && response.status === 401) {
    handleUnauthorized();
    throw new ApiError(401, "This support view has ended.");
  }
  if (response.status === 401 && !options.skipAuthRedirect && (await errorCodeOf(response)) === "SESSION_REVOKED") {
    // Signed out from another device, by a password change or by "This wasn't
    // me". A refresh cannot bring it back, so go straight to sign-in.
    handleUnauthorized("session_revoked");
    throw new ApiError(401, "This session has ended. Please sign in again.");
  }

  if (response.status === 401 && !isRetry && !options.skipAuthRedirect) {
    // Another request may have rotated the token while this one was in flight.
    // Reuse that new token before attempting another refresh.
    const newerToken = getAccessToken();
    const outcome = newerToken && newerToken !== token
      ? "refreshed"
      : await renewSession(generation);
    assertCurrentSession(generation);
    if (outcome === "refreshed") {
      return request<T>(method, path, { ...options, requestId: correlationId }, true);
    }
    if (outcome === "unavailable") throw sessionUnavailableError();
    handleUnauthorized();
    throw new ApiError(401, "Unauthorized – redirecting to login");
  }

  if (response.status === 401 && isRetry && !options.skipAuthRedirect) {
    handleUnauthorized();
    throw new ApiError(401, "Session expired – please sign in again");
  }

  if (response.status === 401 && options.skipAuthRedirect) {
    throw new ApiError(401, "Unauthorized");
  }

  const ct = response.headers.get("content-type") ?? "";
  let data: T;
  try {
    data = ct.includes("application/json")
      ? ((await response.json()) as T)
      : (null as unknown as T);
  } catch {
    throw new ApiError(response.status, "The service returned an unreadable response. Please try again.");
  }
  assertCurrentSession(generation);
  const responseCorrelationId = response.headers.get("x-request-id") ?? correlationId;

  if (!response.ok) {
    const errorBody = data as {
      error?: string;
      message?: string;
      errors?: Array<string | { msg?: string; message?: string }>;
    } | null;
    const firstValidationError = Array.isArray(errorBody?.errors)
      ? errorBody.errors.map((item) => typeof item === "string" ? item : item?.msg || item?.message).find(Boolean)
      : undefined;
    const safeMessage = errorBody?.error || errorBody?.message || firstValidationError;
    const apiError = new ApiError(
      response.status,
      safeMessage || `Request failed (${response.status}). Please try again.`,
      data,
    );
    // Task 220 — surface rate-limit / service retry guidance so the UI can
    // honor it (disabled retry + countdown) instead of inviting a loop.
    apiError.retryAfter = response.headers.get("retry-after");
    apiError.correlationId = responseCorrelationId;
    reportApiFailure({ method, path, status: response.status, requestId: responseCorrelationId, message: apiError.message });
    // 402 is the subscription gate: the workspace is read-only, not broken.
    // Announce it so the shell's banner updates immediately and the merchant
    // learns why their action was refused, instead of seeing a bare error.
    if (response.status === 402) {
      announceSubscriptionBlock(response.status, data);
    }
    throw apiError;
  }

  if (method !== "GET") recordApiAction(method, path);

  return { data, status: response.status, ok: response.ok, correlationId: responseCorrelationId };
}

function get<T = unknown>(
  path: string,
  params?: Record<string, unknown>,
  options?: Omit<RequestOptions, "params" | "body">,
): Promise<ApiResponse<T>> {
  return request<T>("GET", path, { ...options, params });
}

function post<T = unknown>(
  path: string,
  body?: unknown,
  options?: Omit<RequestOptions, "body">,
): Promise<ApiResponse<T>> {
  return request<T>("POST", path, { ...options, body });
}

function put<T = unknown>(
  path: string,
  body?: unknown,
  options?: Omit<RequestOptions, "body">,
): Promise<ApiResponse<T>> {
  return request<T>("PUT", path, { ...options, body });
}

function patch<T = unknown>(
  path: string,
  body?: unknown,
  options?: Omit<RequestOptions, "body">,
): Promise<ApiResponse<T>> {
  return request<T>("PATCH", path, { ...options, body });
}

function del<T = unknown>(
  path: string,
  options?: Omit<RequestOptions, "params" | "body">,
): Promise<ApiResponse<T>> {
  return request<T>("DELETE", path, options);
}

export const api = { get, post, put, patch, delete: del, baseUrl: BASE_URL };
export default api;
