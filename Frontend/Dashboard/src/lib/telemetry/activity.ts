/**
 * First-party activity and error reporting for the Revluma team
 * (POST /api/v1/activity, stored in merchant_activity_events).
 *
 * What it sends: page views, the change a merchant made (method and route,
 * ids replaced by ":id"), browser errors and failed API calls. Never request
 * or response bodies, query strings, form values or anything typed.
 *
 * Off in support views (the team is not the merchant), when signed out, and
 * in tests unless enabled. Reporting can never break or slow the dashboard:
 * it batches, caps itself, and swallows every failure.
 */
import { getAccessToken } from "@/lib/auth/session";
import { isSupportTab } from "@/lib/support/supportMode";

type Kind = "page_view" | "action" | "client_error" | "api_error";

interface ActivityEvent {
  kind: Kind;
  name: string;
  path?: string;
  detail?: Record<string, unknown>;
  at: string;
  client_session: string;
  release: string;
}

const MAX_QUEUE = 100;
const MAX_BATCH = 25;
const FLUSH_MS = 15_000;
const MAX_EVENTS_PER_PAGE_LOAD = 600;
const ERROR_REPEAT_MS = 60_000;

const RELEASE = String(import.meta.env.VITE_RELEASE || "dev").slice(0, 64);

let baseUrl: string | null = null;
let queue: ActivityEvent[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let sentThisLoad = 0;
let started = false;
let enabled = !import.meta.env.TEST && import.meta.env.MODE !== "test";
const recentErrors = new Map<string, number>();
let clientSession: string | null = null;

function sessionId(): string {
  if (clientSession) return clientSession;
  try {
    const existing = sessionStorage.getItem("rv-activity-session");
    if (existing && /^[A-Za-z0-9_-]{6,64}$/.test(existing)) return (clientSession = existing);
  } catch {
    // Storage unavailable: one id per page load.
  }
  const fresh = (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`)
    .replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  clientSession = fresh;
  try {
    sessionStorage.setItem("rv-activity-session", fresh);
  } catch {
    // ignore
  }
  return fresh;
}

const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{3,}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,}|gid:.*)$/i;

/** A route with no query string and ids replaced by ":id". */
export function normalizePath(path: string): string {
  let clean = String(path || "");
  try {
    if (/^https?:\/\//i.test(clean)) clean = new URL(clean).pathname;
  } catch {
    return "/";
  }
  clean = clean.split(/[?#]/)[0] || "/";
  if (!clean.startsWith("/")) clean = `/${clean}`;
  return clean
    .split("/")
    .map((segment) => {
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        // keep as is
      }
      if (ID_SEGMENT.test(decoded) || decoded.includes("@") || decoded.includes(".myshopify.com")) return ":id";
      return decoded.replace(/[^A-Za-z0-9_.:-]/g, "_");
    })
    .join("/")
    .slice(0, 200);
}

function eventName(value: string): string {
  return value.replace(/[^A-Za-z0-9_.:/-]/g, "_").slice(0, 120) || "unknown";
}

function shouldRecord(): boolean {
  return enabled && typeof window !== "undefined" && !isSupportTab();
}

function schedule(): void {
  if (timer || !started) return;
  timer = globalThis.setTimeout(() => {
    timer = undefined;
    void flushActivity();
  }, FLUSH_MS);
}

function push(kind: Kind, name: string, extra: { path?: string; detail?: Record<string, unknown> } = {}): void {
  if (!shouldRecord()) return;
  if (sentThisLoad + queue.length >= MAX_EVENTS_PER_PAGE_LOAD) return;
  queue.push({
    kind,
    name: eventName(name),
    path: extra.path,
    detail: extra.detail,
    at: new Date().toISOString(),
    client_session: sessionId(),
    release: RELEASE,
  });
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  if (queue.length >= MAX_BATCH) void flushActivity();
  else schedule();
}

/** Send what is queued. Never throws; events are dropped if they cannot be sent. */
export async function flushActivity(options: { keepalive?: boolean } = {}): Promise<void> {
  globalThis.clearTimeout(timer);
  timer = undefined;
  if (!baseUrl || !queue.length || !shouldRecord()) return;
  const token = getAccessToken();
  if (!token) return; // Kept until the merchant is signed in (bounded queue).
  const batch = queue.slice(0, MAX_BATCH);
  queue = queue.slice(MAX_BATCH);
  sentThisLoad += batch.length;
  try {
    await fetch(`${baseUrl}/activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      credentials: "omit",
      keepalive: options.keepalive === true,
      body: JSON.stringify({ events: batch }),
    });
  } catch {
    // Reporting is best effort.
  }
  if (queue.length) schedule();
}

export function trackPageView(pathname: string): void {
  const path = normalizePath(pathname);
  push("page_view", "page_view", { path });
}

/** A named product action (e.g. "store.connect_started"). Plain values only. */
export function trackAction(name: string, detail?: Record<string, string | number | boolean | null>): void {
  push("action", name, { path: typeof window !== "undefined" ? normalizePath(window.location.pathname) : undefined, detail });
}

const IGNORED_API = /^\/?(?:activity|auth\/refresh)(?:\/|$)/;

/** Called by the API client after every successful change. */
export function recordApiAction(method: string, path: string): void {
  if (IGNORED_API.test(path.split("?")[0])) return;
  const route = normalizePath(path);
  push("action", `${method.toLowerCase()}:${route}`, {
    path: typeof window !== "undefined" ? normalizePath(window.location.pathname) : undefined,
  });
}

/** Called by the API client for every failed request except sign-in expiry. */
export function reportApiFailure(failure: { method: string; path: string; status: number; requestId?: string | null; message?: string }): void {
  if (failure.status === 401 || IGNORED_API.test(failure.path.split("?")[0])) return;
  const route = normalizePath(failure.path);
  const key = `api ${failure.method} ${route} ${failure.status}`;
  if (repeated(key)) return;
  push("api_error", "api_error", {
    path: typeof window !== "undefined" ? normalizePath(window.location.pathname) : undefined,
    detail: {
      method: failure.method,
      route,
      status: failure.status,
      request_id: failure.requestId || null,
      message: failure.message ? String(failure.message).slice(0, 200) : null,
    },
  });
}

function repeated(key: string, now = Date.now()): boolean {
  const last = recentErrors.get(key);
  if (last && now - last < ERROR_REPEAT_MS) return true;
  recentErrors.set(key, now);
  if (recentErrors.size > 200) recentErrors.clear();
  return false;
}

function fileOf(source: unknown): string | null {
  if (typeof source !== "string" || !source) return null;
  return source.split(/[?#]/)[0].split("/").slice(-1)[0].slice(0, 80) || null;
}

function stackTop(stack: unknown): string | null {
  if (typeof stack !== "string") return null;
  return stack
    .split("\n")
    .slice(0, 4)
    .map((line) => line.replace(/https?:\/\/[^\s)]+/g, (url) => fileOf(url) || "").trim())
    .join(" | ")
    .slice(0, 400);
}

export function reportClientError(error: unknown, context: { source?: string; line?: number; column?: number; kind?: string } = {}): void {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "Unknown error";
  // Browser extensions and cancelled loads are not Revluma bugs.
  if (/ResizeObserver loop|Script error\.?$|chrome-extension:|moz-extension:/i.test(`${message} ${context.source || ""}`)) return;
  const key = `client ${message.slice(0, 120)}`;
  if (repeated(key)) return;
  push("client_error", "client_error", {
    path: typeof window !== "undefined" ? normalizePath(window.location.pathname) : undefined,
    detail: {
      message: message.slice(0, 300),
      type: error instanceof Error ? error.name : context.kind || "error",
      file: fileOf(context.source),
      line: context.line ?? null,
      column: context.column ?? null,
      stack: error instanceof Error ? stackTop(error.stack) : null,
    },
  });
}

/**
 * Start reporting (once). Installs error listeners and flushes when the page
 * is hidden. Returns a cleanup for tests.
 */
export function startActivityTracking(apiBaseUrl: string): () => void {
  if (typeof window === "undefined" || started) return () => {};
  if (isSupportTab()) return () => {};
  baseUrl = apiBaseUrl.replace(/\/+$/, "");
  started = true;
  const onError = (event: ErrorEvent) => reportClientError(event.error ?? event.message, { source: event.filename, line: event.lineno, column: event.colno });
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    // Failed API calls are reported by the client already.
    if (reason && typeof reason === "object" && (reason as { name?: string }).name === "ApiError") return;
    reportClientError(reason, { kind: "unhandledrejection" });
  };
  const onHidden = () => {
    if (document.visibilityState === "hidden") void flushActivity({ keepalive: true });
  };
  const onPageHide = () => { void flushActivity({ keepalive: true }); };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  document.addEventListener("visibilitychange", onHidden);
  window.addEventListener("pagehide", onPageHide);
  schedule();
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", onPageHide);
    globalThis.clearTimeout(timer);
    timer = undefined;
    started = false;
  };
}

/** Test helpers. */
export function setActivityEnabledForTests(value: boolean): void {
  enabled = value;
}
export function resetActivityForTests(): void {
  queue = [];
  sentThisLoad = 0;
  recentErrors.clear();
  globalThis.clearTimeout(timer);
  timer = undefined;
  started = false;
  baseUrl = null;
}
export function pendingActivityForTests(): ActivityEvent[] {
  return [...queue];
}
