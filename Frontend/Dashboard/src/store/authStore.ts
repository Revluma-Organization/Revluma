import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { resolveProfileMembership, onSessionTokenChanged, invalidateSession, currentSessionGeneration, onSessionSynchronisation } from '@/lib/auth/organization';
import { queryClient } from '@/lib/queryClient';
import { api, ApiError, getApiBaseUrl } from '@/lib/api';
import { performLogout } from '@/lib/auth/logout';
import { broadcastLogin, storeRefreshToken, getAccessToken } from '@/lib/auth/session';
import { requestShopifySessionExchange } from '@/lib/shopify/appBridge';
import { SUPPORT_AUTH_KEY, endSupportSession, isSupportTab } from '@/lib/support/supportMode';

/**
 * A support view keeps its auth state in this tab's sessionStorage under its
 * own key, so the person's own `rv-auth` sign-in is never read or replaced.
 */
const supportAuthStorage = {
  getItem: () => { try { return sessionStorage.getItem(SUPPORT_AUTH_KEY); } catch { return null; } },
  setItem: (_name: string, value: string) => { try { sessionStorage.setItem(SUPPORT_AUTH_KEY, value); } catch { /* Storage may be unavailable. */ } },
  removeItem: () => { try { sessionStorage.removeItem(SUPPORT_AUTH_KEY); } catch { /* Storage may be unavailable. */ } },
};

export interface OrgMembership {
  id: string;
  role: string;
  organization_id: string;
  joined_at: string | null;
  status?: string;
  organizations: { id: string; company_name: string };
}

export interface User {
  id: string;
  email: string;
  full_name: string;
  display_name?: string;
  avatar_url?: string | null;
  role: string;
  profile_picture_url?: string | null;
  tenant_id: string;
  active_organization_id?: string | null;
  email_verified: boolean;
  onboarding_status: string;
  membership_tier?: string;
  account_status?: string;
  last_login_at?: string | null;
  two_factor_enabled?: boolean;
  created_at?: string | null;
  organization_memberships?: OrgMembership[];
}

interface AuthState {
  user: User | null;
  loading: boolean;
  error: string | null;
  csrfToken: string | null;
  isHydrated: boolean;
  sessionVerified: boolean;
  /**
   * True once a standalone Shopify OAuth callback bootstrap (`?shopify=connected`)
   * has attempted `/auth/refresh` for this tab lifecycle.
   */
  shopifyBootstrapAttempted: boolean;
  /**
   * The session could not be verified because Revluma was unreachable
   * (offline, timeout, cold start, 5xx). The merchant stays signed in and the
   * check is retried; only a confirmed 401 signs them out.
   */
  sessionUnavailable: boolean;
}

export interface CheckSessionOptions {
  /**
   * Re-validate without hiding the dashboard first (used after a token
   * refresh in the same session). A transient failure keeps the verified view.
   */
  background?: boolean;
}

interface AuthUserResponse {
  id: string;
  email: string;
  full_name: string;
  active_organization_id?: string | null;
  email_verified?: boolean;
  onboarding_completed?: boolean;
  profile_picture_url?: string | null;
}

interface AuthEnvelope {
  requires_2fa?: boolean;
  temp_token?: string;
  data?: {
    requires_2fa?: boolean;
    temp_token?: string;
    access_token?: string;
    refresh_token?: string;
    user?: AuthUserResponse;
  };
}

interface AuthActions {
  setUser: (user: User | null) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setCsrfToken: (token: string | null) => void;
  setHydrated: (hydrated: boolean) => void;
  login: (email: string, password: string) => Promise<{ requires2FA: boolean; tempToken?: string } | void>;
  verify2FA: (code: string, tempToken: string, trustDevice: boolean) => Promise<void>;
  exchangeShopifySession: () => Promise<boolean>;
  restoreCookieSession: () => Promise<boolean>;
  logout: (allSessions?: boolean) => Promise<void>;
  checkSession: (options?: CheckSessionOptions) => Promise<void>;
  selectWorkspace: (organizationId: string) => Promise<void>;
  clearError: () => void;
  changePassword: (current: string, newPass: string, confirm: string) => Promise<void>;
  /** Reset in-memory auth state after a cross-tab logout (storage already cleared). */
  resetLocalAuthState: () => void;
  synchroniseSession: () => void;
}

type AuthStore = AuthState & AuthActions;

let sessionRequest = 0;

/** Backoff for re-verifying a session after a transient failure. */
const SESSION_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000];
let sessionRetryTimer: ReturnType<typeof setTimeout> | undefined;
let sessionRetryAttempt = 0;

function cancelSessionRetry(): void {
  globalThis.clearTimeout(sessionRetryTimer);
  sessionRetryTimer = undefined;
  sessionRetryAttempt = 0;
}

/**
 * Network failures, timeouts, rate limits and server errors say nothing about
 * whether the session is valid. Only these are retried; everything else
 * (including an unverifiable profile) keeps the previous strict behaviour.
 */
export function isTransientSessionError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 0) return error.message !== 'The request was cancelled.';
  return error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500;
}

export const useAuthStore = create<AuthStore>()(
  persist(
    (set, get) => ({
      user: null,
      loading: false,
      error: null,
      csrfToken: null,
      isHydrated: false,
      sessionVerified: false,
      shopifyBootstrapAttempted: false,
      sessionUnavailable: false,

      setUser: (user) => set({ user }),
      setLoading: (loading) => set({ loading }),
      setError: (error) => set({ error }),
      setCsrfToken: (csrfToken) => set({ csrfToken }),
      setHydrated: (isHydrated) => set({ isHydrated }),
      clearError: () => set({ error: null }),
      resetLocalAuthState: () => {
        invalidateSession();
        sessionRequest += 1;
        cancelSessionRetry();
        try { sessionStorage.removeItem('rv-auth'); } catch { /* Storage may be unavailable. */ }
        set({ sessionVerified: false, sessionUnavailable: false, shopifyBootstrapAttempted: true, user: null, csrfToken: null, loading: false, error: null });
      },
      synchroniseSession: () => {
        // The person's own sign-in changing in another tab does not affect a support view.
        if (isSupportTab()) return;
        const token = getAccessToken();
        if (token === get().csrfToken) return;
        invalidateSession();
        sessionRequest += 1;
        // Adopt shared credentials before any persisted set can overwrite them.
        let user: User | null = null;
        for (const storage of [localStorage, sessionStorage]) {
          try {
            const stored = JSON.parse(storage.getItem('rv-auth') || 'null')?.state;
            if (token && (stored?.accessToken || stored?.csrfToken) === token) {
              user = stored.user ? { ...stored.user, tenant_id: stored.user.tenant_id || stored.user.active_organization_id || '', role: 'unknown' } : null;
              break;
            }
          } catch { /* Ignore malformed legacy records and verify with the server. */ }
        }
        set({ csrfToken: token, user, sessionVerified: false });
        queryClient.clear();
        if (get().csrfToken) void get().checkSession();
      },

      changePassword: async (currentPassword, newPassword) => {
  set({ loading: true, error: null });
  try {
    await api.post('/auth/change-password', {
      current_password: currentPassword,
      new_password: newPassword,
    });
    set({ loading: false });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to change password';
    set({ loading: false, error: message });
    throw err;
  }
},

      login: async (email, password) => {
        let generation = currentSessionGeneration();
        set({ loading: true, error: null });
        try {
          // Changed typing to 'any' to dynamically handle both 2FA and normal login responses
          const res = await api.post<AuthEnvelope>('/auth/login', { account: { email, password } });
          if (generation !== currentSessionGeneration()) return;

          // --- PHASE 1: 2FA INTERCEPTION ---
          if (res.data.requires_2fa || res.data.data?.requires_2fa) {
            set({ loading: false });
            return {
              requires2FA: true,
              tempToken: res.data.temp_token || res.data.data?.temp_token || res.data.data?.access_token
            };
          }

          // --- PHASE 1: STANDARD LOGIN (If 2FA is OFF) ---
          // A 2xx without a token payload is a contract violation, not a
          // signed-in session: fail loudly here instead of destructuring
          // `undefined` and dying with "Cannot read properties of undefined".
          const session = res.data.data;
          if (!session?.access_token || !session.user) {
            throw new ApiError(0, 'Login response carried no session');
          }
          const { access_token, refresh_token, user } = session;

          invalidateSession();
          generation = currentSessionGeneration();
          queryClient.clear();
          storeRefreshToken(refresh_token);
          broadcastLogin();

          set({
            csrfToken: access_token,
            user: {
              id: user.id,
              email: user.email,
              full_name: user.full_name,
              display_name: user.full_name.split(' ')[0],
              avatar_url: null,
              profile_picture_url: user.profile_picture_url || null,
              role: 'unknown',
              tenant_id: user.active_organization_id || '',
              email_verified: user.email_verified === true,
              onboarding_status: user.onboarding_completed ? 'completed' : 'pending',
            },
            loading: false,
            error: null,
          });
        } catch (err: unknown) {
          if (generation !== currentSessionGeneration()) return;
          set({ loading: false, error: 'Invalid email or password. Please try again.' });
          throw err;
        }
        await get().checkSession();
      },

      // --- PHASE 2: 2FA VERIFICATION ---
      verify2FA: async (code, tempToken, trustDevice) => {
        let generation = currentSessionGeneration();
        set({ loading: true, error: null });
        try {
          // Pass the boolean to backend's endpoint
          const res = await api.post<AuthEnvelope>('/auth/2fa/verify',
            { code, trust_device: trustDevice },
            { accessToken: tempToken, skipAuthRedirect: true }
          );
          if (generation !== currentSessionGeneration()) return;

          // Once verified, grab the real tokens and finally log the user in!
          const verifiedSession = res.data.data;
          if (!verifiedSession?.access_token || !verifiedSession.user) {
            throw new ApiError(0, '2FA verification returned no session');
          }
          const { access_token, refresh_token, user } = verifiedSession;

          invalidateSession();
          generation = currentSessionGeneration();
          queryClient.clear();
          storeRefreshToken(refresh_token);
          broadcastLogin();

          set({
            csrfToken: access_token,
            user: {
              id: user.id,
              email: user.email,
              full_name: user.full_name,
              display_name: user.full_name.split(' ')[0],
              avatar_url: null,
              profile_picture_url: user.profile_picture_url || null,
              role: 'unknown',
              tenant_id: user.active_organization_id || '',
              email_verified: user.email_verified === true,
              onboarding_status: user.onboarding_completed ? 'completed' : 'pending',
            },
            loading: false,
            error: null,
          });
        } catch (err: unknown) {
          if (generation !== currentSessionGeneration()) return;
          set({ loading: false, error: 'Invalid 2FA code. Please try again.' });
          throw err;
        }
        await get().checkSession();
      },

      exchangeShopifySession: async () => {
        const generation = currentSessionGeneration();
        set({ loading: true, error: null });
        try {
          const exchanged = await requestShopifySessionExchange(getApiBaseUrl());
          if (generation !== currentSessionGeneration()) return false;
          if (!exchanged?.access_token || !exchanged?.user) {
            set({ loading: false });
            return false;
          }
          invalidateSession();
          queryClient.clear();
          storeRefreshToken();
          broadcastLogin();

          set({
            csrfToken: exchanged.access_token,
            user: {
              id: exchanged.user.id,
              email: exchanged.user.email,
              full_name: exchanged.user.full_name,
              display_name: exchanged.user.full_name.split(' ')[0],
              avatar_url: null,
              profile_picture_url: exchanged.user.profile_picture_url || null,
              role: exchanged.role || 'owner',
              tenant_id: exchanged.active_organization_id || exchanged.user.active_organization_id || '',
              email_verified: exchanged.user.email_verified === true,
              onboarding_status: exchanged.user.onboarding_completed ? 'completed' : 'pending',
            },
            loading: false,
            error: null,
          });
          await get().checkSession();
          return Boolean(get().sessionVerified);
        } catch {
          if (generation === currentSessionGeneration()) set({ loading: false });
          return false;
        }
      },

      restoreCookieSession: async () => {
        const generation = currentSessionGeneration();
        set({ loading: true, error: null });
        try {
          const response = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: '{}',
          });
          if (generation !== currentSessionGeneration()) return false;
          const payload = await response.json().catch(() => null) as {
            data?: { access_token?: string };
          } | null;
          const accessToken = payload?.data?.access_token;
          if (!response.ok || !accessToken) {
            set({ loading: false, shopifyBootstrapAttempted: true });
            return false;
          }
          invalidateSession();
          queryClient.clear();
          storeRefreshToken();
          broadcastLogin();
          set({
            csrfToken: accessToken,
            loading: true,
            error: null,
          });
          await get().checkSession();
          if (generation === currentSessionGeneration()) {
            set({ shopifyBootstrapAttempted: true });
          }
          return Boolean(get().sessionVerified);
        } catch {
          if (generation === currentSessionGeneration()) {
            set({ loading: false, shopifyBootstrapAttempted: true });
          }
          return false;
        }
      },

      checkSession: async (options = {}) => {
        const requestId = ++sessionRequest;
        const generation = currentSessionGeneration();
        const isCurrent = () => requestId === sessionRequest && generation === currentSessionGeneration();
        const background = options.background === true && get().sessionVerified;
        globalThis.clearTimeout(sessionRetryTimer);
        if (!background) set({ loading: true, sessionVerified: false });
        try {
          type Membership = {
            id: string;
            role: string;
            organization_id: string;
            joined_at: string | null;
            organizations: { id: string; company_name: string };
          };
          type ProfileData = {
            id: string;
            full_name: string;
            email: string;
            email_verified: boolean;
            onboarding_completed: boolean;
            profile_picture_url?: string;
            organizations?: Array<{ id: string }>;
            organization_members?: Membership[];
            organization_memberships?: Membership[];
            active_organization_id?: string | null;
          };
          let u: ProfileData | null = null;
          try {
            const res = await api.get<{ success: boolean; data: ProfileData }>('/auth/me');
            if (!res.data.success) throw new Error('Session could not be verified.');
            u = res.data.data;
          } catch (error) {
            if (!isCurrent()) return;
            // Compatibility fallback is only for deployments without /auth/me.
            // Never repeat a forbidden, timed-out or unauthorized session probe.
            if (!(error instanceof Error && 'status' in error && (error as { status?: unknown }).status === 404)) throw error;
            const res2 = await api.get<{ success: boolean; data: ProfileData }>('/auth/getProfile');
            if (!res2.data.success) throw new Error('Session could not be verified.');
            u = res2.data.data;
          }

          if (!isCurrent()) return;
          if (!u) throw new Error('No user data returned');

          const memberships = u.organization_members ?? u.organization_memberships ?? [];
          const selected = resolveProfileMembership(memberships, u.active_organization_id);
          const role = selected?.role ?? 'unknown';
          const tenantId = selected?.organization_id ?? '';

          set({
            csrfToken: getAccessToken(),
            user: {
              id: u.id,
              email: u.email,
              full_name: u.full_name,
              display_name: u.full_name.split(' ')[0],
              avatar_url: u.profile_picture_url || null,
              profile_picture_url: u.profile_picture_url || null,
              role,
              tenant_id: tenantId,
              email_verified: u.email_verified ?? false,
              onboarding_status: u.onboarding_completed ? 'completed' : 'pending',
              organization_memberships: memberships.filter(member => !("status" in member) || member.status === "active"),
            },
            loading: false,
            sessionVerified: true,
            sessionUnavailable: false,
          });
          cancelSessionRetry();
        } catch (error) {
          if (!isCurrent()) return;
          if (isTransientSessionError(error)) {
            // Revluma could not be reached: this is not a sign-out. Keep the
            // credentials, keep a verified view if there is one, and retry.
            if (background) { set({ loading: false }); return; }
            set({ loading: false, sessionVerified: false, sessionUnavailable: true });
            const delay = SESSION_RETRY_DELAYS_MS[Math.min(sessionRetryAttempt, SESSION_RETRY_DELAYS_MS.length - 1)];
            sessionRetryAttempt += 1;
            sessionRetryTimer = globalThis.setTimeout(() => {
              const state = useAuthStore.getState();
              if (state.csrfToken && state.sessionUnavailable && !state.sessionVerified) void state.checkSession();
            }, delay);
            return;
          }
          // 401 already clears storage + redirects via api.ts.
          cancelSessionRetry();
          set({ user: null, csrfToken: null, loading: false, sessionVerified: false, sessionUnavailable: false });
        }
      },

      selectWorkspace: async (organizationId) => {
        const current = get().user;
        if (!current) throw new Error('Sign in before selecting a workspace.');
        invalidateSession();
        sessionRequest += 1;
        let generation = currentSessionGeneration();
        set({ sessionVerified: false, user: { ...current, role: 'unknown' } });
        queryClient.clear();
        try {
          const response = await api.post<{ success: boolean; data: { access_token: string; active_organization_id: string; role: string } }>('/auth/workspace', { organization_id: organizationId });
          if (generation !== currentSessionGeneration()) throw new Error('Session changed during workspace selection.');
          const context = response.data.data;
          if (!response.data.success || context?.active_organization_id !== organizationId || !context.access_token) throw new Error('Workspace selection could not be verified.');
          invalidateSession();
          generation = currentSessionGeneration();
          queryClient.clear();
          set({ csrfToken: context.access_token, sessionVerified: false, user: { ...current, tenant_id: organizationId, role: 'unknown' } });
          await get().checkSession();
          if (!get().sessionVerified || get().user?.tenant_id !== organizationId) throw new Error('Workspace membership could not be verified.');
        } catch (error) {
          if (generation === currentSessionGeneration()) await get().checkSession();
          throw error;
        }
      },

      logout: async (allSessions = false) => {
        if (isSupportTab()) {
          // Closes the support view only; nothing is signed out.
          endSupportSession('ended');
          return;
        }
        // Clear Zustand state first so ProtectedRoute cannot flash auth UI during redirect.
        const accessToken = getAccessToken() || undefined;
        get().resetLocalAuthState();
        await performLogout({ allSessions, accessToken });
      },
    }),
    {
      name: 'rv-auth',
      storage: createJSONStorage(() => (isSupportTab() ? supportAuthStorage : localStorage)),
      partialize: (state) => ({
        user: state.user,
        csrfToken: state.csrfToken,
      }),
      merge: (persisted, current) => {
        const stored = persisted as Partial<AuthState> | undefined;
        return { ...current, csrfToken: stored?.csrfToken || null,
          user: stored?.user ? { ...stored.user, tenant_id: stored.user.tenant_id || stored.user.active_organization_id || '', role: 'unknown' } : null,
          sessionVerified: false, sessionUnavailable: false };
      },
      onRehydrateStorage: () => {
        invalidateSession();
        sessionRequest += 1;
        return (state) => {
          if (state) {
            state.setHydrated(true);
          }
        };
      },
    }
  )
);

// Refresh rotates storage and in-memory credentials together, then rechecks roles.
onSessionTokenChanged(accessToken => {
  if (!useAuthStore.getState().csrfToken || getAccessToken() !== accessToken) return;
  useAuthStore.setState({ csrfToken: accessToken });
  // Same session, same workspace: re-check roles without tearing down the
  // dashboard the merchant is using.
  void useAuthStore.getState().checkSession({ background: true });
});
onSessionSynchronisation(() => useAuthStore.getState().synchroniseSession());
