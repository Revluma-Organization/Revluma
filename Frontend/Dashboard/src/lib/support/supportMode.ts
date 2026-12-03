/**
 * Revluma support view: the team sees a merchant's dashboard exactly as the
 * merchant does, read-only, without the merchant sending screenshots.
 *
 * The admin API returns a link like /dashboard/overview#rv_support=<token>.
 * The token is in the #fragment so it never reaches a server log or a
 * Referer header; this module moves it into sessionStorage (this tab only)
 * and removes it from the address bar before anything renders.
 *
 * A support tab is isolated from the person's own Revluma sign-in in the
 * same browser: it never refreshes, never writes or clears `rv-auth`, never
 * broadcasts sign-in or sign-out to other tabs, never reports activity, and
 * blocks every change before it is sent (the API refuses them too).
 *
 * No imports from the API client or session helpers: they import this.
 */

export const SUPPORT_SESSION_KEY = "rv-support-session";
const SUPPORT_HASH_PARAM = "rv_support";
/** The persisted auth store uses this key while a support view is open. */
export const SUPPORT_AUTH_KEY = "rv-support-auth";
export const SUPPORT_ENDED_EVENT = "revluma:support-ended";
export const SUPPORT_READ_ONLY_MESSAGE = "Support view is read-only. Nothing can be changed from it.";

export interface SupportSession {
  token: string;
  actor: string;
  email: string;
  userId: string;
  organizationId: string;
  expiresAt: number;
}

let memory: SupportSession | null = null;
let ended = false;

function decodeClaims(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const json = decodeURIComponent(
      Array.from(atob(padded), (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join(""),
    );
    const claims = JSON.parse(json) as unknown;
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A support session from a token, or null when it is not a usable one. */
export function parseSupportToken(token: string, now = Date.now()): SupportSession | null {
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  const claims = decodeClaims(token);
  if (!claims || claims.type !== "support") return null;
  const exp = typeof claims.exp === "number" ? claims.exp * 1000 : 0;
  if (exp <= now) return null;
  const str = (value: unknown) => (typeof value === "string" ? value : "");
  if (!str(claims.sub) || !str(claims.tenantId) || !str(claims.sid)) return null;
  return {
    token,
    actor: str(claims.actor) || "Revluma support",
    email: str(claims.email),
    userId: str(claims.sub),
    organizationId: str(claims.tenantId),
    expiresAt: exp,
  };
}

function readStored(): SupportSession | null {
  try {
    const raw = sessionStorage.getItem(SUPPORT_SESSION_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as { token?: unknown };
    return typeof stored?.token === "string" ? parseSupportToken(stored.token) : null;
  } catch {
    return null;
  }
}

/**
 * Seed the auth store's support storage so the protected routes see a signed
 * in user straight away; /auth/me then fills in the real profile.
 */
function seedAuthStore(session: SupportSession): void {
  try {
    sessionStorage.setItem(SUPPORT_AUTH_KEY, JSON.stringify({
      state: {
        csrfToken: session.token,
        user: {
          id: session.userId,
          email: session.email,
          full_name: session.email || "Merchant",
          role: "unknown",
          tenant_id: session.organizationId,
          email_verified: true,
          onboarding_status: "completed",
        },
      },
      version: 0,
    }));
  } catch {
    // Storage unavailable: the in-memory session still works for this page.
  }
}

/**
 * Run once, before the app renders: adopt a token from the address bar,
 * strip it, and restore a support view after a reload of this tab.
 */
export function bootSupportMode(): SupportSession | null {
  if (typeof window === "undefined") return null;
  const hash = window.location.hash || "";
  const match = hash.match(new RegExp(`[#&]${SUPPORT_HASH_PARAM}=([^&]+)`));
  if (match) {
    const remaining = hash.replace(new RegExp(`[#&]?${SUPPORT_HASH_PARAM}=[^&]+`), "").replace(/^#?&?/, "");
    try {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + (remaining ? `#${remaining}` : ""));
    } catch {
      // Older browsers: the token stays in the fragment, which is never sent anywhere.
    }
    const session = parseSupportToken(decodeURIComponent(match[1]));
    if (session) {
      memory = session;
      ended = false;
      try {
        sessionStorage.setItem(SUPPORT_SESSION_KEY, JSON.stringify({ token: session.token }));
      } catch {
        // Kept in memory only.
      }
      seedAuthStore(session);
      return session;
    }
  }
  const stored = readStored();
  if (stored) {
    memory = stored;
    return stored;
  }
  try {
    sessionStorage.removeItem(SUPPORT_SESSION_KEY);
    sessionStorage.removeItem(SUPPORT_AUTH_KEY);
  } catch {
    // ignore
  }
  return null;
}

/** The open support view, or null. Expiry ends it. */
export function getSupportSession(now = Date.now()): SupportSession | null {
  if (ended) return null;
  const session = memory ?? readStored();
  if (!session) return null;
  if (session.expiresAt <= now) {
    endSupportSession("expired");
    return null;
  }
  memory = session;
  return session;
}

export function isSupportMode(): boolean {
  return getSupportSession() !== null;
}

/**
 * This tab is (or was) a support view. Stays true after the view ends, so
 * nothing in this tab can sign the person out of their own account, write
 * their stored session or broadcast to their other tabs.
 */
export function isSupportTab(): boolean {
  return ended || getSupportSession() !== null;
}

/** True once a support view in this tab has ended (shows the ended screen). */
export function supportSessionEnded(): boolean {
  return ended;
}

/**
 * End the support view in this tab only. The person's own Revluma sign-in
 * (in other tabs or later in this one) is untouched.
 */
export function endSupportSession(reason: "ended" | "expired" | "revoked" = "ended"): void {
  const wasOpen = memory !== null || ended === false;
  memory = null;
  ended = true;
  try {
    sessionStorage.removeItem(SUPPORT_SESSION_KEY);
    sessionStorage.removeItem(SUPPORT_AUTH_KEY);
  } catch {
    // ignore
  }
  if (wasOpen && typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent(SUPPORT_ENDED_EVENT, { detail: { reason } }));
    } catch {
      // ignore
    }
  }
}

/** Test helper. */
export function resetSupportModeForTests(): void {
  memory = null;
  ended = false;
  try {
    sessionStorage.removeItem(SUPPORT_SESSION_KEY);
    sessionStorage.removeItem(SUPPORT_AUTH_KEY);
  } catch {
    // ignore
  }
}
