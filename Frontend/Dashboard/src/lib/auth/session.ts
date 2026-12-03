/**
 * Centralized client-side session management.
 * All logout / purge paths must go through these helpers — no duplicated clears.
 */

import {
  AUTH_CHANNEL_NAME,
  AUTH_STORAGE_KEYS,
  LOGIN_PATH,
  type AuthBroadcastMessage,
} from "./constants";
import { invalidateSession } from './organization';
import { endSupportSession, getSupportSession, isSupportTab } from '@/lib/support/supportMode';

let authChannel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    return null;
  }
  if (!authChannel) {
    authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME);
  }
  return authChannel;
}

/** Remove every auth-related key from localStorage and sessionStorage. */
export function clearAuthStorage(): void {
  invalidateSession();
  // A support view ends on its own; the person's own sign-in is never touched.
  if (isSupportTab()) {
    endSupportSession("ended");
    return;
  }
  for (const key of AUTH_STORAGE_KEYS) {
    try {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    } catch {
      // Storage may be unavailable (private mode / iframe restrictions).
    }
  }
}

/**
 * The refresh token lives only in the HttpOnly cookie the API sets; scripts
 * can never read it, so an XSS bug cannot steal a long-lived credential.
 * Older releases kept a copy in storage: this removes it and stores nothing.
 */
export function storeRefreshToken(_token?: string | null): void {
  for (const storage of [localStorage, sessionStorage]) {
    try {
      storage.removeItem("revluma_refresh_token");
    } catch {
      // Storage may be unavailable (private mode / iframe restrictions).
    }
  }
}

/** Always null: the refresh token is never available to scripts. */
export function getRefreshToken(): null {
  return null;
}

/**
 * Read the access token from either localStorage or sessionStorage
 * (login.html may use sessionStorage when "remember me" is off).
 */
export function getAccessToken(): string | null {
  if (isSupportTab()) return getSupportSession()?.token ?? null;
  for (const storage of [localStorage, sessionStorage]) {
    try {
      const raw = storage.getItem("rv-auth");
      if (!raw) continue;
      const parsed = JSON.parse(raw) as {
        state?: { accessToken?: string; csrfToken?: string };
      };
      const token = parsed?.state?.accessToken ?? parsed?.state?.csrfToken ?? null;
      if (token) return token;
    } catch {
      // continue
    }
  }
  return null;
}

/** Notify sibling tabs that the session ended. */
export function broadcastLogout(): void {
  if (isSupportTab()) return;
  const message: AuthBroadcastMessage = { type: "logout", at: Date.now() };
  try {
    getChannel()?.postMessage(message);
  } catch {
    // ignore
  }
  try {
    // storage event fallback for older browsers / Safari quirks
    localStorage.setItem("revluma_auth_event", JSON.stringify(message));
    localStorage.removeItem("revluma_auth_event");
  } catch {
    // ignore
  }
}

export function broadcastLogin(): void {
  if (isSupportTab()) return;
  const message: AuthBroadcastMessage = { type: "login", at: Date.now() };
  try {
    getChannel()?.postMessage(message);
  } catch {
    // ignore
  }
}

/**
 * Subscribe to cross-tab auth events. Returns an unsubscribe function.
 */
export function onAuthBroadcast(
  handler: (message: AuthBroadcastMessage) => void,
): () => void {
  const channel = getChannel();
  // Sign-ins and sign-outs in the person's other tabs do not affect a support view.
  const onMessage = (event: MessageEvent<AuthBroadcastMessage>) => {
    if (isSupportTab()) return;
    if (event?.data?.type) handler(event.data);
  };
  const onStorage = (event: StorageEvent) => {
    if (isSupportTab()) return;
    if (event.key !== "revluma_auth_event" || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue) as AuthBroadcastMessage;
      if (parsed?.type) handler(parsed);
    } catch {
      // ignore
    }
  };

  channel?.addEventListener("message", onMessage);
  window.addEventListener("storage", onStorage);

  return () => {
    channel?.removeEventListener("message", onMessage);
    window.removeEventListener("storage", onStorage);
  };
}

/** Hard navigate to the login page without leaving protected history entries. */
export function redirectToLogin(replace = true, preserveDestination = true): void {
  if (typeof window === "undefined") return;
  // A support tab shows its own "support view ended" screen instead.
  if (isSupportTab()) return;
  const path = window.location.pathname;
  if (path.startsWith("/auth/") || path === "/login") return;
  const destination = preserveDestination && path.startsWith("/dashboard/")
    ? `${LOGIN_PATH}?next=${encodeURIComponent(path + (window.location.search || ""))}`
    : LOGIN_PATH;

  if (replace) window.location.replace(destination);
  else window.location.href = destination;
}

export { LOGIN_PATH };
