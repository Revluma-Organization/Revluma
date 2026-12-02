/**
 * Active sessions and security activity: API types and the formatting rules
 * the Settings > Active sessions page and the "This wasn't me" page share.
 * Pure functions only, so they are unit tested without rendering.
 */
import { api } from "@/lib/api";

export type DeviceType = "desktop" | "mobile" | "tablet" | "unknown";
export type AuthMethod = "password" | "google" | "apple";

export interface ActiveSession {
  id: string;
  current: boolean;
  device: {
    label: string;
    browser: string | null;
    browserVersion: string | null;
    os: string | null;
    osVersion: string | null;
    type: DeviceType;
  };
  location: {
    label: string | null;
    city: string | null;
    region: string | null;
    country: string | null;
    countryCode: string | null;
  };
  ipAddress: string | null;
  signInIpAddress: string | null;
  authMethod: AuthMethod | string;
  mfaVerified: boolean;
  userAgent: string | null;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  idleExpiresAt: string | null;
}

export interface SessionPolicy {
  absoluteLifetimeDays: number;
  idleTimeoutDays: number;
  maxSessions: number;
}

export interface SessionsPayload {
  sessions: ActiveSession[];
  currentSessionId: string | null;
  policy: SessionPolicy;
}

export interface SecurityEvent {
  id: string;
  type: string;
  createdAt: string;
  sessionId: string | null;
  device: { label: string | null; type: DeviceType | null };
  location: string | null;
  ipAddress: string | null;
  metadata: {
    method?: string;
    mfa?: boolean;
    newDevice?: boolean;
    count?: number;
    reason?: string;
    targetDevice?: string;
    targetLocation?: string | null;
    emailSent?: boolean;
  };
}

export interface SecurityActivityPage {
  events: SecurityEvent[];
  nextCursor: string | null;
}

interface Envelope<T> {
  success?: boolean;
  data?: T;
}

export async function fetchSessions(signal?: AbortSignal): Promise<SessionsPayload> {
  const res = await api.get<Envelope<SessionsPayload>>("/auth/sessions", undefined, { signal });
  const data = res.data?.data;
  return {
    sessions: Array.isArray(data?.sessions) ? data.sessions : [],
    currentSessionId: data?.currentSessionId ?? null,
    policy: data?.policy ?? { absoluteLifetimeDays: 30, idleTimeoutDays: 7, maxSessions: 25 },
  };
}

export async function fetchSecurityActivity(before?: string | null, signal?: AbortSignal): Promise<SecurityActivityPage> {
  const res = await api.get<Envelope<SecurityActivityPage>>(
    "/auth/security/activity",
    { limit: 15, ...(before ? { before } : {}) },
    { signal },
  );
  const data = res.data?.data;
  return { events: Array.isArray(data?.events) ? data.events : [], nextCursor: data?.nextCursor ?? null };
}

export async function revokeSession(id: string): Promise<void> {
  await api.delete(`/auth/sessions/${encodeURIComponent(id)}`);
}

export async function revokeOtherSessions(): Promise<number> {
  const res = await api.delete<{ revokedSessions?: number }>("/auth/sessions/others");
  return Number(res.data?.revokedSessions ?? 0);
}

// ── Formatting ───────────────────────────────────────────────────────────────

/**
 * Lists show a partial address so a screen share or a glance over the
 * shoulder does not reveal it; the full address is one click away.
 *   105.112.122.221      -> 105.112.•••.•••
 *   2001:db8:85a3::8a2e  -> 2001:db8:•••
 */
export function maskIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const value = ip.replace(/^::ffff:/i, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    const [a, b] = value.split(".");
    return `${a}.${b}.•••.•••`;
  }
  if (value.includes(":")) {
    const groups = value.split(":").filter(Boolean);
    return `${groups.slice(0, 2).join(":")}:•••`;
  }
  return value;
}

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 60 * 60 * 1000],
  ["month", 30 * 24 * 60 * 60 * 1000],
  ["week", 7 * 24 * 60 * 60 * 1000],
  ["day", 24 * 60 * 60 * 1000],
  ["hour", 60 * 60 * 1000],
  ["minute", 60 * 1000],
];

/** "Just now", "5 minutes ago", "yesterday", "in 6 days". */
export function formatRelative(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "Unknown";
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return "Unknown";
  const diff = at - now;
  if (Math.abs(diff) < 60 * 1000) return "Just now";
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(diff) >= size || unit === "minute") {
      const text = formatter.format(Math.round(diff / size), unit);
      return text.charAt(0).toUpperCase() + text.slice(1);
    }
  }
  return "Just now";
}

/** "29 Nov 2026, 22:30 WAT", in the viewer's own time zone. */
export function formatAbsolute(iso: string | null | undefined): string {
  if (!iso) return "Unknown";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

/** A session seen in the last two minutes is "Active now". */
export function isActiveNow(iso: string | null | undefined, now: number = Date.now()): boolean {
  if (!iso) return false;
  const at = new Date(iso).getTime();
  return !Number.isNaN(at) && now - at < 2 * 60 * 1000;
}

export function authMethodLabel(method: string | null | undefined): string {
  switch (method) {
    case "google": return "Google";
    case "apple": return "Apple";
    case "password": return "Email and password";
    default: return "Unknown";
  }
}

export function versionedName(name: string | null, version: string | null): string | null {
  if (!name) return null;
  return version ? `${name} ${version}` : name;
}

export type EventTone = "neutral" | "positive" | "warning" | "danger";

export interface EventDescription {
  title: string;
  tone: EventTone;
}

function plural(count: number | undefined, one: string, many: string): string {
  const n = Number(count ?? 0);
  return `${n} ${n === 1 ? one : many}`;
}

/** Plain-language line for one audit event. */
export function describeEvent(event: SecurityEvent): EventDescription {
  const m = event.metadata || {};
  const via = m.method && ["google", "apple"].includes(m.method) ? ` with ${authMethodLabel(m.method)}` : "";
  switch (event.type) {
    case "sign_in":
      return { title: m.newDevice ? `Signed in from a new device${via}` : `Signed in${via}`, tone: m.newDevice ? "warning" : "neutral" };
    case "new_device_alert":
      return {
        title: m.emailSent === false ? "New device detected" : "New sign-in alert emailed to you",
        tone: "warning",
      };
    case "sign_in_failed":
      return { title: "Failed sign-in attempt (wrong password)", tone: "warning" };
    case "account_locked":
      return { title: "Sign-in paused after repeated failed attempts", tone: "danger" };
    case "two_factor_failed":
      return { title: "Incorrect 2-step verification code", tone: "warning" };
    case "two_factor_enabled":
      return { title: "2-step verification turned on", tone: "positive" };
    case "two_factor_disabled":
      return { title: "2-step verification turned off", tone: "warning" };
    case "password_changed":
      return { title: "Password changed, other sessions signed out", tone: "positive" };
    case "password_reset":
      return { title: "Password reset, every session signed out", tone: "positive" };
    case "session_revoked":
      return { title: m.targetDevice ? `Signed out ${m.targetDevice}` : "Signed out a session", tone: "neutral" };
    case "sessions_revoked":
      return m.reason === "signed_out_everywhere"
        ? { title: "Signed out everywhere", tone: "neutral" }
        : { title: `Signed out ${plural(m.count, "other session", "other sessions")}`, tone: "neutral" };
    case "signed_out":
      return { title: "Signed out", tone: "neutral" };
    case "account_secured":
      return { title: `Account secured from an email link, ${plural(m.count, "session", "sessions")} ended`, tone: "positive" };
    case "refresh_token_reuse":
      return { title: "A session was ended because its sign-in token was reused", tone: "danger" };
    case "account_claimed":
      return { title: "Email confirmed by Google or Apple, an unverified password was removed", tone: "positive" };
    case "google_linked":
      return { title: "Google sign-in linked", tone: "positive" };
    default:
      return { title: "Security event", tone: "neutral" };
  }
}

/** API error codes the security screens react to. */
export const SECURITY_ERROR = {
  currentSession: "CURRENT_SESSION",
  sessionUnknown: "SESSION_UNKNOWN",
  linkInvalid: "LINK_INVALID",
  linkUsed: "LINK_USED",
  linkExpired: "LINK_EXPIRED",
} as const;

export function errorCodeOf(error: unknown): string | null {
  const body = (error as { body?: { code?: unknown } } | null)?.body;
  return typeof body?.code === "string" ? body.code : null;
}
