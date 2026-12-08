import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';
import { WorkspaceSelection } from './WorkspaceSelection';
import { LOGIN_PATH } from '@/lib/auth/constants';
import { isShopifyEmbedded } from '@/lib/shopify/appBridge';
import { Fragment, type ReactNode } from 'react';

interface ProtectedRouteProps {
  children: ReactNode;
}

/**
 * Blocks protected UI until auth state has hydrated, then redirects
 * unauthenticated users to login without rendering dashboard content.
 */
export const ProtectedRoute = ({ children }: ProtectedRouteProps) => {
  const user = useAuthStore((s) => s.user);
  const csrfToken = useAuthStore((s) => s.csrfToken);
  const sessionVerified = useAuthStore((s) => s.sessionVerified);
  const isHydrated = useAuthStore((s) => s.isHydrated);
  const sessionUnavailable = useAuthStore((s) => s.sessionUnavailable);
  const loading = useAuthStore((s) => s.loading);
  const shopifyBootstrapAttempted = useAuthStore((s) => s.shopifyBootstrapAttempted);
  const checkSession = useAuthStore((s) => s.checkSession);
  const exchangeShopifySession = useAuthStore((s) => s.exchangeShopifySession);
  const location = useLocation();
  const embeddedShopify = isShopifyEmbedded(location.search);

  // Revluma could not be reached to confirm the session (phone just woke,
  // offline, or the API is starting). The merchant is still signed in.
  if (isHydrated && user && csrfToken && !sessionVerified && sessionUnavailable) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-6">
        <div role="status" aria-live="polite" className="w-full max-w-sm text-center">
          <h1 className="text-base font-semibold text-t1">Reconnecting to Revluma</h1>
          <p className="mt-2 text-sm text-t2">
            You're still signed in. We couldn't reach Revluma just now and will keep trying.
          </p>
          <button
            type="button"
            onClick={() => { void checkSession(); }}
            disabled={loading}
            className="mt-5 inline-flex h-9 items-center justify-center rounded border border-border-md bg-bg-3 px-4 text-sm font-medium text-t1 transition-colors hover:border-border-hv disabled:opacity-60"
          >
            {loading ? "Trying again…" : "Try again"}
          </button>
        </div>
      </div>
    );
  }

  const isAuthenticated = Boolean(user && csrfToken);
  const searchParams = new URLSearchParams(location.search);
  const shopParam = (searchParams.get('shop') || '').trim().toLowerCase();
  const standaloneShopifyBootstrap =
    !isAuthenticated &&
    (searchParams.get('shopify') === 'connected' || /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shopParam)) &&
    !shopifyBootstrapAttempted;

  if (
    !isHydrated ||
    (user && csrfToken && !sessionVerified) ||
    (embeddedShopify && loading && !isAuthenticated) ||
    standaloneShopifyBootstrap
  ) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-background"
        aria-busy="true"
        aria-label="Loading session"
      />
    );
  }

  if (!isAuthenticated) {
    if (embeddedShopify) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-background px-6">
          <div role="status" className="w-full max-w-sm text-center">
            <h1 className="text-base font-semibold text-t1">Connecting your Shopify store</h1>
            <p className="mt-2 text-sm text-t2">
              Revluma signs you in automatically from your Shopify Admin session. Click below to retry if needed.
            </p>
            <button
              type="button"
              onClick={() => { void exchangeShopifySession(); }}
              disabled={loading}
              className="mt-5 inline-flex h-9 items-center justify-center rounded border border-border-md bg-bg-3 px-4 text-sm font-medium text-t1 transition-colors hover:border-border-hv disabled:opacity-60"
            >
              {loading ? "Connecting…" : "Retry Shopify sign-in"}
            </button>
          </div>
        </div>
      );
    }
    // Prefer hard navigate to the static login page (outside the SPA).
    // Navigate is used as a fallback for in-app /login route.
    if (typeof window !== 'undefined') {
      const returnTo = encodeURIComponent(location.pathname + location.search);
      window.location.replace(`${LOGIN_PATH}?next=${returnTo}`);
      return null;
    }
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  if (!user) return null;
  if (!user.tenant_id) return <WorkspaceSelection />;
  // A workspace switch is a hard client-data boundary. Remount the complete
  // protected subtree so local pages, streams and non-React-query caches from
  // the previous organization cannot survive the context change.
  return <Fragment key={user.tenant_id}>{children}</Fragment>;
};
