/**
 * Production logout orchestrator.
 *
 * Flow:
 *  1. Best-effort server revoke (HttpOnly refresh cookie + access token).
 *  2. Clear all client auth storage.
 *  3. Clear TanStack Query caches.
 *  4. Sync logout across tabs.
 *  5. Hard-redirect to login (replace) — never leave protected history.
 *
 * Server failure never blocks local sign-out.
 */

import { api } from "@/lib/api";
import { invalidateSession } from './organization';
import { queryClient } from "@/lib/queryClient";
import { endSupportSession, isSupportTab } from "@/lib/support/supportMode";
import {
  broadcastLogout,
  clearAuthStorage,
  getAccessToken,
  redirectToLogin,
} from "./session";

export interface LogoutOptions {
  /** Credential captured before the authenticated UI is cleared. */
  accessToken?: string;
  /** When true, revoke every refresh token for the user. */
  allSessions?: boolean;
  /** Skip navigation (used by cross-tab listeners that already have their UI). */
  skipRedirect?: boolean;
}

let logoutInFlight: Promise<void> | null = null;

function clearClientSession(): void {
  clearAuthStorage();
  try {
    queryClient.clear();
    queryClient.removeQueries();
  } catch {
    // QueryClient may not be mounted in tests / HTML pages.
  }
  broadcastLogout();
}

async function revokeServerSession(allSessions: boolean, accessToken?: string): Promise<void> {
  const endpoint = allSessions ? "/auth/logout-all" : "/auth/logout";
  try {
    // The HttpOnly refresh cookie (and the access token) identify the session.
    await api.post(endpoint, {}, { skipAuthRedirect: true, accessToken });
  } catch (err) {
    // Network / 401 / 404 — local clear still proceeds.
    const status = typeof err === "object" && err !== null && "status" in err
      ? (err as { status?: unknown }).status : undefined;
    console.warn("[auth] Server logout failed; clearing local session anyway.", { status });
  }
}

/**
 * Perform a full enterprise logout. Concurrent callers share one in-flight promise.
 */
export async function performLogout(options: LogoutOptions = {}): Promise<void> {
  // "Sign out" in a support view only closes the view: no server call, and
  // the person's own Revluma session stays signed in.
  if (isSupportTab()) {
    endSupportSession("ended");
    return;
  }
  if (logoutInFlight) return logoutInFlight;
  invalidateSession();

  logoutInFlight = (async () => {
    const { allSessions = false, skipRedirect = false } = options;

    await revokeServerSession(allSessions, options.accessToken || getAccessToken() || undefined);
    clearClientSession();

    if (!skipRedirect) {
      redirectToLogin(true, false);
    }
  })().finally(() => {
    logoutInFlight = null;
  });

  return logoutInFlight;
}

/** Local-only purge used by cross-tab listeners (no second server call). */
export function purgeLocalSession(redirect = true): void {
  clearClientSession();
  if (redirect) redirectToLogin(true, false);
}
