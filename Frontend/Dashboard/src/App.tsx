import { lazy, Suspense, useEffect } from 'react';
import { MotionConfig } from 'framer-motion';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useThemeStore } from './store';
import { useAuthStore } from './store/authStore';
import { AuthProvider } from './context/AuthContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AuthSync } from './components/AuthSync';
import { DashboardRoutes } from './routes';
import { DashboardLayout } from './components/layout/DashboardLayout';
import Overview from './pages/Overview';
import { InvestigationPreview } from "@/components/rev/InvestigationPreview";
import { StoreReadinessPreview } from "@/components/command-center/StoreReadinessPreview";
import { StorePixelPreview } from "@/components/integrations/StorePixelPreview";
import { BriefPreview } from "@/components/command-center/BriefPreview";
import { BriefDocumentPreview } from "@/components/command-center/BriefDocumentPreview";
import { PerformancePreview } from "@/components/command-center/PerformancePreview";
import LoginRedirect, { ForgotPasswordRedirect } from './pages/LoginRedirect';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';
import { TooltipProvider } from './components/ui/tooltip';
import { Toaster as Sonner } from './components/ui/sonner';
import { Toaster } from './components/ui/toaster';
import NotFound from './pages/NotFound';
import SecureAccount from './pages/SecureAccount';
import { getAccessToken } from './lib/auth/session';
import { getApiBaseUrl } from './lib/api';
import { persistShopifyContext, readShopifyContext } from './lib/shopify/appBridge';
import { startActivityTracking, trackPageView } from './lib/telemetry/activity';
import { SupportViewBanner, SupportViewEnded, useSupportViewState } from './components/SupportViewBanner';

const AutomationPreview = import.meta.env.DEV
  ? lazy(() => import('./pages/settings/AutomationPreview'))
  : null;

function App() {
  const automationPreviewPath = import.meta.env.DEV && window.location.pathname === '/dashboard/__preview/automation';
  const initializeTheme = useThemeStore((s) => s.initializeTheme);
  const checkSession = useAuthStore((s) => s.checkSession);
  const isHydrated = useAuthStore((s) => s.isHydrated);
  const support = useSupportViewState();
  const location = useLocation();

  // Page views, failed requests and browser errors for the Revluma team
  // (never in a support view: the team is not the merchant).
  useEffect(() => {
    if (automationPreviewPath) return;
    return startActivityTracking(getApiBaseUrl());
  }, [automationPreviewPath]);

  useEffect(() => {
    if (automationPreviewPath || (!location.pathname.startsWith('/dashboard/') && !location.pathname.startsWith('/embedded/'))) return;
    trackPageView(location.pathname);
  }, [location.pathname, automationPreviewPath]);

  useEffect(() => {
    return initializeTheme();
  }, [initializeTheme]);

  useEffect(() => {
    if (automationPreviewPath || !isHydrated) return;
    const params = new URLSearchParams(location.search);
    const shopifyCtx = readShopifyContext(location.search);
    if (shopifyCtx.embedded) {
      persistShopifyContext(shopifyCtx);
      // Fresh App Bridge launch or missing access token inside Shopify Admin:
      // exchange the Shopify session token automatically (no email/password gate).
      if (shopifyCtx.idToken || !getAccessToken()) {
        void useAuthStore.getState().exchangeShopifySession();
        return;
      }
    }
    const shopParam = (params.get('shop') || '').trim().toLowerCase();
    const standaloneShopifyReturn =
      params.get('shopify') === 'connected' ||
      /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shopParam);
    if (!getAccessToken() && standaloneShopifyReturn) {
      void useAuthStore.getState().restoreCookieSession();
      return;
    }
    // Only hit the network when a token exists — avoids redirect loops for guests.
    if (getAccessToken()) {
      void checkSession();
    }
  }, [isHydrated, checkSession, automationPreviewPath, location.search]);

  // Sample presentation never mounts authentication synchronisation or session requests.
  if (automationPreviewPath && AutomationPreview) {
    return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
      ? <Suspense fallback={<p>Loading preview…</p>}><AutomationPreview /></Suspense>
      : <NotFound />;
  }

  if (support.ended) return <SupportViewEnded />;

  return (
    // Task 220 — honor the OS reduced-motion preference for every
    // framer-motion animation in the app (orbs, wiggles, orbit rings,
    // page transitions) without disabling functional state changes.
    <MotionConfig reducedMotion="user">
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AuthSync />
        {support.session && <SupportViewBanner session={support.session} />}
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <Routes>
            {import.meta.env.DEV && (
              <>
              <Route
                path="/dashboard/__preview"
                element={
                  ["localhost", "127.0.0.1"].includes(window.location.hostname)
                    ? <DashboardLayout />
                    : <NotFound />
                }
              >
                <Route
                  index
                  element={
                    <>
                      <div
                        role="status"
                        className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-t1"
                      >
                        Local UI preview only. Backend unavailable.
                        Store information and intelligence findings are not verified.
                      </div>
                      <Overview />
                    </>
                  }
                />
              </Route>
              {/*
                DEV-only harness for the full-screen investigation takeover.
                The real stage needs a live WebRTC call, which a preview
                cannot open; this renders the same components with the same
                props the call would pass, so the visuals can be seen and
                compared without a microphone. Gated to localhost like the
                preview route above.
              */}
              <Route
                path="/dashboard/__preview/investigation"
                element={
                  ["localhost", "127.0.0.1"].includes(window.location.hostname)
                    ? <InvestigationPreview />
                    : <NotFound />
                }
              />
              <Route
                path="/dashboard/__preview/brief"
                element={
                  ["localhost", "127.0.0.1"].includes(window.location.hostname)
                    ? <BriefPreview />
                    : <NotFound />
                }
              />
              {/*
                Store Performance harness. `import.meta.env.DEV` is the real
                gate — it is stripped from production builds entirely, so this
                route cannot exist on a deployed origin. The hostname check
                above is not sufficient on its own (a proxied dev sandbox host
                is neither localhost nor production), and the section has too
                many honest edge states to verify by unit test alone.
              */}
              {import.meta.env.DEV && (
                <Route
                  path="/dashboard/__preview/performance"
                  element={<PerformancePreview />}
                />
              )}
              {/* Harness for the Storefront insight card's states. */}
              {import.meta.env.DEV && (
                <Route
                  path="/dashboard/__preview/store-pixel"
                  element={<StorePixelPreview />}
                />
              )}
              {/* Harness for the rebuilt Store Readiness & Performance screen. */}
              {import.meta.env.DEV && (
                <Route
                  path="/dashboard/__preview/store-readiness"
                  element={<StoreReadinessPreview />}
                />
              )}
              {/* Harness for the rebuilt Operational Brief document. */}
              {import.meta.env.DEV && (
                <Route
                  path="/dashboard/__preview/brief-document"
                  element={<BriefDocumentPreview />}
                />
              )}
              </>
            )}
            {/* Public: the "This wasn't me" link from new sign-in emails. */}
            <Route path="/dashboard/secure-account" element={<SecureAccount />} />
            <Route
              path="/dashboard/*"
              element={
                <ProtectedRoute>
                  <DashboardRoutes />
                </ProtectedRoute>
              }
            />
            <Route
              path="/embedded/*"
              element={
                <ProtectedRoute>
                  <DashboardRoutes />
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<LoginRedirect />} />
            <Route path="/forgot-password" element={<ForgotPasswordRedirect />} />
            <Route path="/" element={<Navigate to="/dashboard/overview" replace />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
    </MotionConfig>
  );
}

export default App;
