// src/pages/Integrations.tsx
import { motion, AnimatePresence } from "framer-motion";
import {
  ExternalLink, Plug, WifiOff, X, Info, CheckCircle2, CircleX, Loader2,
  Clock, ShieldCheck, ArrowUpRight, Code2, Sparkles
} from "lucide-react";
import { Fragment, useState, useEffect, useCallback, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { cn } from "@/lib/utils";
import { api, ApiError } from "@/lib/api";
import type { DataHealthSummary } from "@/lib/revStoreContext";
import { shopifyCallbackFailure } from "@/lib/shopifyCallbackMessages";
import { capabilityLabel, startCapabilityAuthorization } from "@/lib/shopifyAuthorization";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { DESIGN_TOKENS } from "@/lib/DesignConstants";
import magentoLogo from "@/assets/magento-logo.png";
// Bundled (Simple Icons, CC0): a third-party icon CDN must never be able to
// break the integrations page.
import shopifyLogo from "@/assets/shopify-logo.svg";
import bigcommerceLogo from "@/assets/bigcommerce-logo.svg";
import squarespaceLogo from "@/assets/squarespace-logo.svg";
import GlassmorphismCard from "@/components/GlassmorphismCard";
import { createPortal } from "react-dom";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { explainWorkspaceError, resourceLanguage, resourceName } from "@/lib/workspaceCommunication";
import { workspaceDesign } from "@/lib/workspaceDesign";
import { WorkspaceStatus } from "@/components/workspace/WorkspaceStatus";
import { useAuthStore } from "@/store/authStore";
import { isSupportMode } from "@/lib/support/supportMode";

import { useIntegrationStates } from "@/hooks/useIntegrationStates";
import { MerchantJourneyStatus } from "@/components/MerchantJourneyStatus";
import { IntegrationStatusBadge } from "@/components/IntegrationStatus";
import { SyncProgressCard } from "@/components/SyncProgress";
import { StorePixelCard } from "@/components/integrations/StorePixelCard";
import { StoreConnectionCheck } from "@/components/integrations/StoreConnectionCheck";
import {
  platformStatusFromStates,
  normalizeIntegrationState,
} from "@/lib/integrationState";

interface Platform {
  id: "shopify" | "woocommerce";
  name: string;
  tagline: string;
  description: string;
  logo: string;
  accentColor: string;
  accentBg: string;
  accentBorder: string;
  docsUrl: string;
  features: string[];
  popular?: boolean;
}

interface ComingSoonPlatform {
  name: string;
  tagline: string;
  logo?: string;
  icon?: React.ElementType;
  accentColor: string;
}

interface WebhookDetail {
  topic: string;
  status: "registered" | "running" | "failed" | "not_attempted" | "unknown";
  error?: string | null;
  attempt_count?: number;
  started_at?: string | null;
  completed_at?: string | null;
  registration_status?: string;
  last_verified_at?: string | null;
  delivery?: { status: string; last_processed_at: string | null; failed_deliveries: number; duplicate_deliveries: number; backlog: number };
}

interface IntegrationDiagnostic {
  reason_code: string;
  severity: "info" | "warning" | "error";
  explanation: string;
  merchant_action_required: boolean;
  recommended_action: string;
  retry_eligible: boolean;
  reconnect_eligible: boolean;
}

interface SyncResource {
  resource: string;
  required: boolean;
  status: string;
  retrieved_record_count: number | null;
  persisted_record_count: number | null;
  pagination_complete: boolean;
  last_successful_sync: string | null;
  error_code: string | null;
}

interface ConnectedStore {
  id: string;
  platform: Platform["id"];
  shop_domain: string;
  status: string;
  installed_at: string | null;
  connection_status: "connected" | "disconnected";
  connection_state?: string;
  reconnect_eligible?: boolean;
  diagnostic?: IntegrationDiagnostic;
  diagnostics?: {
    connection: { authorization: string; authorization_verified_at: string | null };
    synchronization: { status: string; attempt_count: number; required_resources_complete: boolean; resources: SyncResource[] };
    webhooks: { registration: { complete: boolean }; delivery: { status: string; note: string } };
  };
  setup_status: "disconnected" | "webhooks_pending" | "in_progress" | "failed" | "pending" | "complete" | "recovering";
  webhooks_registered: number | null;
  webhooks_required: number | null;
  webhook_details?: WebhookDetail[] | null;
  last_synced_at: string | null;
  sync_status?: "pending" | "in_progress" | "complete" | "complete_with_limitations" | "partial" | "failed";
  // A scheduled refresh of an already synchronized store (setup stays complete).
  sync_refreshing?: boolean;
  // Server-evaluated data health — the same source of truth Rev answers from.
  data_health?: DataHealthSummary | null;
  monitoring_mode?: "disconnected" | "webhook_and_sync" | "sync_only_limited" | "awaiting_verified_sync";
  // Task 213 — canonical rev-integration-state-v1 block (additive) from the
  // product API. The UI normalizes it fail-closed; a missing/invalid block
  // renders as `unknown`, never as connected.
  integration_state?: unknown;
}

function isStoreSetupComplete(store: ConnectedStore): boolean {
  const webhooksRegistered = store.webhooks_registered ?? 0;
  const webhooksRequired = store.webhooks_required ?? 0;
  return store.connection_status === "connected" &&
    store.setup_status === "complete" &&
    webhooksRequired > 0 &&
    webhooksRegistered >= webhooksRequired &&
    Boolean(store.last_synced_at);
}

// Platform config
const PLATFORMS: Platform[] = [
  {
    id: "shopify",
    name: "Shopify",
    tagline: "The world's leading e-commerce platform",
    description:
      "Connect Shopify to sync store data, uncover verified revenue leaks, and run Watchdog alerts, Discount Shield, Cart Recovery, and Shopify Flow triggers.",
    logo: shopifyLogo,
    accentColor: "#5C8F4D",
    accentBg: "hsl(142 40% 42% / 0.10)",
    accentBorder: "hsl(142 40% 42% / 0.28)",
    docsUrl: "https://shopify.dev/docs/apps/auth/oauth",
    popular: true,
    features: [
      "Checkout activity available from Shopify",
      "Real-time order and customer sync",
      "Evidence-backed operational findings",
      "Webhook-based OOS and inventory updates",
    ],
  },

];

const COMING_SOON: ComingSoonPlatform[] = [
  { name: "BigCommerce", tagline: "Open SaaS commerce", logo: bigcommerceLogo, accentColor: "#34313F" },
  { name: "Magento", tagline: "Adobe Commerce", logo: magentoLogo, accentColor: "#F46F25" },
  { name: "Squarespace", tagline: "All-in-one website builder", logo: squarespaceLogo, accentColor: "#111111" },
  { name: "Custom API", tagline: "Bring your own stack", icon: Code2, accentColor: "#4C8DFF" },
];

function FieldInfo({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`How to find your ${title}`}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-t3 transition-colors hover:text-t1"
        >
          <Info className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-[280px] border-border-md bg-bg-3 p-3.5 text-t2 shadow-elegant"
      >
        <p className="mb-1.5 flex items-center gap-1.5 text-[0.78rem] font-semibold text-t1">
          <ShieldCheck className="h-3.5 w-3.5" style={{ color: "hsl(var(--accent))" }} />
          {title}
        </p>
        <div className="space-y-1.5 text-[0.74rem] leading-relaxed text-t2">{children}</div>
      </PopoverContent>
    </Popover>
  );
}

function LogoTile({ src, alt, size = 14 }: { src: string; alt: string; size?: number }) {
  // A logo that fails to load shows the platform initial, never broken-image alt text.
  const [failed, setFailed] = useState(false);
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-2xl bg-white shadow-sm ring-1 ring-black/[0.06]",
        size === 14 ? "h-14 w-14 p-2.5" : "h-10 w-10 p-2",
      )}
    >
      {failed ? (
        <span aria-hidden={alt ? undefined : true} className="text-lg font-semibold text-slate-700">{alt ? alt.charAt(0) : ""}</span>
      ) : (
        <img src={src} alt={alt} className="h-full w-full object-contain" onError={() => setFailed(true)} />
      )}
    </div>
  );
}

// The store list must answer quickly or fail visibly: a spinner is never shown
// for longer than this. Background refreshes while setup is running are spaced
// out and never overlap, so a slow answer cannot be cancelled by the next poll.
const STORE_LIST_TIMEOUT_MS = 15_000;
const SETUP_POLL_INTERVAL_MS = 5_000;

export default function Integrations() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Task 213 canonical states remain authoritative for per-store presentation.
  const { states, byStoreId, loading: statesLoading, refetch: refetchStates } = useIntegrationStates();
  const [stores, setStores] = useState<ConnectedStore[]>([]);
  const [loading, setLoading] = useState(true);
  const [storeLoadError, setStoreLoadError] = useState(false);
  const [retryingStoreIds, setRetryingStoreIds] = useState<string[]>([]);
  const [reconnectingStoreIds, setReconnectingStoreIds] = useState<string[]>([]);
  const [disconnectingStoreIds, setDisconnectingStoreIds] = useState<string[]>([]);
  const [confirmDisconnectStoreId, setConfirmDisconnectStoreId] = useState<string | null>(null);
  const [journeyRefreshKey, setJourneyRefreshKey] = useState(0);
  const lastJourneySignatureRef = useRef<string | null>(null);
  const suppressNextJourneySyncRef = useRef(false);
  const [webhookDetailsStoreId, setWebhookDetailsStoreId] = useState<string | null>(null);
  const [retryFeedback, setRetryFeedback] = useState<{ storeId: string; state: "running" | "success" | "partial" | "failed"; message: string } | null>(null);

  // Shopify Modal State
  const [shopifyModalOpen, setShopifyModalOpen] = useState(false);
  const [scannedCustomDomain, setScannedCustomDomain] = useState<string | null>(null);
  const [shopDomain, setShopDomain] = useState(() => {
    const paramShop = (searchParams.get("shop") || "").trim().toLowerCase();
    if (/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(paramShop)) {
      return paramShop.replace(/\.myshopify\.com$/, "");
    }
    try {
      const saved = (window.sessionStorage.getItem("revluma_scanned_shop") || "").trim().toLowerCase();
      if (/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(saved)) {
        return saved.replace(/\.myshopify\.com$/, "");
      }
      return "";
    } catch {
      return "";
    }
  });
  const organizationId = useAuthStore(state => state.user?.tenant_id || null);
  const storeRequestRef = useRef(0);
  const storeAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  // True once a store list has been shown; later refreshes update it silently.
  const storesLoadedRef = useRef(false);
  const storeRequestInFlightRef = useRef(false);

  // Connect success/failure feedback
  const [statusCard, setStatusCard] = useState<{
    open: boolean;
    type: "success" | "error";
    title: string;
    message: string;
    buttonText?: string;
  }>({ open: false, type: "success", title: "", message: "" });

  const showStatusCard = useCallback((type: "success" | "error", title: string, message: string, buttonText?: string) => {
    setStatusCard({ open: true, type, title, message, buttonText });
  }, []);

  function closeStatusCard() {
    setStatusCard((prev) => ({ ...prev, open: false }));
  }

  function getErrorMessage(e: unknown, fallback: string): string {
    const explanation = explainWorkspaceError(e);
    return explanation.body || fallback;
  }


  // Fetch initial statuses
  // A newer request (the URL cleanup after a Shopify callback re-runs the
  // effects, and setup polling runs every 2 s) aborts the older one. Callers
  // of a superseded request get the newest request's result, not null, so the
  // callback check never reports "could not be verified" just because the list
  // was refreshed underneath it.
  const latestStatusesRef = useRef<Promise<ConnectedStore[] | null> | null>(null);
  const fetchStatuses = useCallback((options: { background?: boolean } = {}): Promise<ConnectedStore[] | null> => {
    const background = options.background === true;
    // A background refresh never cancels a request that is still running; it
    // waits for that answer instead. Cancelling it every poll meant a response
    // slower than the poll interval could never arrive.
    if (background && storeRequestInFlightRef.current && latestStatusesRef.current) {
      return latestStatusesRef.current;
    }
    const request = ++storeRequestRef.current;
    storeAbortRef.current?.abort();
    const controller = new AbortController();
    storeAbortRef.current = controller;
    const superseded = (): Promise<ConnectedStore[] | null> | null => {
      const latest = latestStatusesRef.current;
      return mountedRef.current && latest && latest !== promise ? latest : null;
    };
    storeRequestInFlightRef.current = true;
    const promise = (async (): Promise<ConnectedStore[] | null> => {
      // Only the first load shows a loading state. Afterwards the last verified
      // list stays on screen while it is refreshed.
      if (!storesLoadedRef.current) setLoading(true);
      try {
        const res = await api.get<{ success: boolean; data: { stores: ConnectedStore[] } }>("/stores", undefined, { signal: controller.signal, timeoutMs: STORE_LIST_TIMEOUT_MS });
        const stores = res.data?.data?.stores?.filter(store => store.platform === "shopify");
        if (request !== storeRequestRef.current || controller.signal.aborted || !mountedRef.current) return superseded();
        if (res.data?.success !== true || !Array.isArray(stores)) {
          throw new Error("The store list response was invalid.");
        }
        setStores(stores);
        setStoreLoadError(false);
        storesLoadedRef.current = true;
        return stores;
      } catch (error) {
        if (request !== storeRequestRef.current || controller.signal.aborted || !mountedRef.current) return superseded();
        const status = typeof error === "object" && error !== null && "status" in error
          ? (error as { status?: unknown }).status : undefined;
        console.error("Failed to fetch store statuses", { status, background });
        // A failed background refresh keeps the last verified list on screen;
        // the next refresh tries again. Only a missing list is an error state.
        if (!(background && storesLoadedRef.current)) setStoreLoadError(true);
        return null;
      } finally {
        if (request === storeRequestRef.current) {
          storeRequestInFlightRef.current = false;
          if (mountedRef.current) setLoading(false);
        }
      }
    })();
    latestStatusesRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    storesLoadedRef.current = false;
    storeRequestInFlightRef.current = false;
    lastJourneySignatureRef.current = null;
    suppressNextJourneySyncRef.current = false;
    setStores([]);
    setStoreLoadError(false);
    return () => {
      mountedRef.current = false;
      storeRequestRef.current += 1;
      storeAbortRef.current?.abort();
    };
  }, [organizationId]);

  // Opened from Shopify (custom-distribution install link / admin app), OR
  // carried in from our public /scan -> onboarding funnel via ?shop= or
  // sessionStorage.revluma_scanned_shop. When not connected yet, auto-open
  // Connect Shopify so the merchant does not have to re-hunt for the button.
  const installShopRef = useRef<string | null>(null);
  const scannedCustomDomainRef = useRef<string | null>(null);
  if (installShopRef.current === null) {
    const arrivedFromCallback = Boolean(searchParams.get("shopify")) || searchParams.has("connected");
    const paramShop = (searchParams.get("shop") || "").trim().toLowerCase();
    let savedScanShop = "";
    try {
      savedScanShop = (window.sessionStorage.getItem("revluma_scanned_shop") || "").trim().toLowerCase();
    } catch {
      savedScanShop = "";
    }
    const isMyshopify = (val: string) => /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(val);
    const isHostname = (val: string) =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(val);

    if (!arrivedFromCallback && isMyshopify(paramShop)) {
      installShopRef.current = paramShop;
    } else if (!arrivedFromCallback && savedScanShop && (!paramShop || paramShop === savedScanShop)) {
      if (isMyshopify(savedScanShop)) {
        installShopRef.current = savedScanShop;
      } else if (isHostname(savedScanShop)) {
        installShopRef.current = "";
        scannedCustomDomainRef.current = savedScanShop;
      } else {
        installShopRef.current = "";
      }
    } else {
      installShopRef.current = "";
    }
  }
  useEffect(() => {
    const installShop = installShopRef.current;
    const customDomain = scannedCustomDomainRef.current;
    if ((!installShop && !customDomain) || loading || storeLoadError) return;
    installShopRef.current = "";
    scannedCustomDomainRef.current = null;
    try {
      window.sessionStorage.removeItem("revluma_scanned_shop");
      window.sessionStorage.removeItem("revluma_scan_id");
    } catch {
      // ignore storage errors
    }
    if (installShop && stores.some(store => store.shop_domain === installShop && store.connection_status === "connected")) return;
    if (customDomain && stores.some(store => store.connection_status === "connected")) return;
    if (installShop) {
      setShopDomain(installShop.replace(/\.myshopify\.com$/, ""));
    } else if (customDomain) {
      setScannedCustomDomain(customDomain);
    }
    setShopifyModalOpen(true);
  }, [loading, storeLoadError, stores]);

  useEffect(() => {
    const callbackStatus = searchParams.get("shopify");
    if (callbackStatus === "cancelled") {
      showStatusCard("error", "Shopify Authorization Cancelled", "No new Shopify authorization was saved. Any previous connection state is shown below; you can start again when ready.");
      const next = new URLSearchParams(searchParams);
      next.delete("shopify");
      next.delete("shop");
      next.delete("stage");
      next.delete("reference");
      next.delete("reason");
      setSearchParams(next, { replace: true });
      void fetchStatuses();
      void refetchStates();
      return;
    }
    const connectionAttempt = ["connected", "authorized", "recovery_pending", "reconnect_failed", "error"].includes(callbackStatus || "") ||
      searchParams.has("connected");
    if (connectionAttempt) {
      const callbackShop = searchParams.get("shop");
      const failureReason = searchParams.get("reason");
      const failureReference = searchParams.get("reference");
      const authorizationOutcome = searchParams.get("authorization");
      const approvedCapabilities = (searchParams.get("capabilities") || "").split(",").map((item) => item.trim()).filter(Boolean);
      void fetchStatuses().then((result) => {
        const shopifyStore = result?.find(
          (store) => store.platform === "shopify" &&
            store.connection_status === "connected" &&
            (!callbackShop || store.shop_domain === callbackShop),
        );
        if (!result) {
          showStatusCard("error", "Connection Could Not Be Verified", "Revluma could not confirm the saved Shopify connection. Refresh the page or try again.");
        } else if (!shopifyStore) {
          if (callbackStatus === "error") {
            const failure = shopifyCallbackFailure(failureReason, failureReference);
            showStatusCard("error", failure.title, failure.message);
          } else {
            showStatusCard(
              "error",
              "Shopify Connection Not Found",
              "Shopify returned to Revluma, but no saved connection was found for this store in your account. Please try connecting again.",
            );
          }
        } else if (authorizationOutcome === "approved" || authorizationOutcome === "partially_granted") {
          // Capability approval: the registry was updated from the scopes
          // Shopify actually granted and retrieval resumed server-side.
          showStatusCard(
            "success",
            authorizationOutcome === "approved" ? "Access Approved" : "Access Partially Approved",
            `${approvedCapabilities.length ? `Revluma can now read ${approvedCapabilities.map(capabilityLabel).join(", ")} and is retrieving it automatically.` : "Shopify returned to Revluma."}${authorizationOutcome === "partially_granted" ? " Some requested access was not granted; Rev will say when a question depends on it." : ""}`,
            "Got it",
          );
        } else if (!isStoreSetupComplete(shopifyStore)) {
          const setupFailed = shopifyStore.setup_status === "failed";
          showStatusCard(
            setupFailed ? "error" : "success",
            setupFailed ? "Shopify Authorized — Recovery Needs Attention" : "Shopify Authorization Verified",
            setupFailed
              ? shopifyStore.diagnostic?.explanation || "Authorization was verified, but webhook or synchronization recovery needs attention. Review the diagnostics below."
              : "Shopify authorization is verified. Webhook registration and synchronization have their own status below; initial sync is not claimed complete until every required resource finishes.",
            "View recovery status",
          );
        } else {
          showStatusCard(
            "success",
            "Shopify Store Connected",
            "Your saved Shopify connection and initial synchronization have been verified.",
            "Got it",
          );
        }
      });
      const next = new URLSearchParams(searchParams);
      next.delete("shopify");
      next.delete("connected");
      next.delete("shop");
      next.delete("stage");
      next.delete("reference");
      next.delete("reason");
      next.delete("authorization");
      next.delete("capabilities");
      next.delete("authorization_request");
      setSearchParams(next, { replace: true });
      void refetchStates();
      setJourneyRefreshKey((n) => n + 1);
    } else {
      void fetchStatuses();
    }
  }, [fetchStatuses, refetchStates, searchParams, setSearchParams, showStatusCard]);

  const journeySyncSignature =
    states.map((s) => `${s.store.id}:${s.overall_status}:${s.synchronization.state}`).join("|")
    + ";"
    + stores.map((s) => `${s.id}:${s.connection_status}:${s.connection_state ?? ""}:${s.setup_status ?? ""}:${s.sync_status ?? ""}`).join("|");

  useEffect(() => {
    if (loading || statesLoading || storeLoadError) return;
    if (states.length === 0 && stores.length === 0) return;
    if (lastJourneySignatureRef.current === null) {
      lastJourneySignatureRef.current = journeySyncSignature;
      return;
    }
    if (lastJourneySignatureRef.current !== journeySyncSignature) {
      lastJourneySignatureRef.current = journeySyncSignature;
      if (suppressNextJourneySyncRef.current) {
        suppressNextJourneySyncRef.current = false;
        return;
      }
      setJourneyRefreshKey((n) => n + 1);
    }
  }, [journeySyncSignature, loading, statesLoading, storeLoadError, states.length, stores.length]);

  const shopifySetupInProgress = stores.some((store) => store.platform === "shopify" && (store.connection_state === "reconnecting" || (store.connection_status === "connected" && (store.setup_status === "in_progress" || store.setup_status === "webhooks_pending" || store.setup_status === "pending" || store.setup_status === "recovering"))));
  // While a first-time setup is genuinely running, refresh the list in the
  // background. Canonical states poll themselves (useIntegrationStates).
  useEffect(() => {
    if (!shopifySetupInProgress) return;
    const intervalId = window.setInterval(() => {
      void fetchStatuses({ background: true });
    }, SETUP_POLL_INTERVAL_MS);
    return () => window.clearInterval(intervalId);
  }, [shopifySetupInProgress, fetchStatuses]);

  async function handleRetryStoreSetup(storeId: string) {
    if (retryingStoreIds.includes(storeId)) return;
    setRetryingStoreIds((current) => [...current, storeId]);
    setRetryFeedback({ storeId, state: "running", message: "Starting the Shopify setup retry…" });
    try {
      await api.post("/shopify/retry-setup", { store_id: storeId });
      setRetryFeedback({ storeId, state: "running", message: "Retry accepted. Checking webhook registration and initial sync status…" });

      // The API starts the retry asynchronously. Poll the saved store status instead
      // of claiming success just because the request was accepted.
      const deadline = Date.now() + 60000;
      let latest: ConnectedStore | undefined;
      while (Date.now() < deadline && mountedRef.current) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
        const result = await fetchStatuses();
        latest = result?.find((store) => store.id === storeId);
        if (!latest) continue;

        const webhookCount = latest.webhooks_registered ?? 0;
        const requiredCount = latest.webhooks_required ?? 0;
        if (latest.setup_status === "complete" && requiredCount > 0 && webhookCount >= requiredCount && latest.last_synced_at) {
          setRetryFeedback({ storeId, state: "success", message: "All required webhooks are registered and the initial sync is complete." });
          showStatusCard("success", "Shopify Store Connected", "All required setup checks passed. Your store is connected and its initial sync has completed.", "Got it");
          return;
        }
        if (latest.setup_status === "failed") {
          const detail = `Setup is still failing. ${webhookCount}/${requiredCount || "?"} webhooks are registered. Check the setup logs or try again after the underlying error is fixed.`;
          setRetryFeedback({ storeId, state: "failed", message: detail });
          showStatusCard("error", "Shopify Setup Needs Attention", detail);
          return;
        }
      }

      const webhookCount = latest?.webhooks_registered ?? 0;
      const requiredCount = latest?.webhooks_required ?? 0;
      const detail = latest
        ? `The retry is still running or incomplete after 60 seconds. ${webhookCount}/${requiredCount || "?"} webhooks are registered. You can keep this page open and refresh the status.`
        : "Revluma accepted the retry, but could not confirm the latest status. Refresh the page before retrying again.";
      setRetryFeedback({ storeId, state: "partial", message: detail });
      showStatusCard("error", "Shopify Setup Not Yet Complete", detail);
    } catch (e) {
      const detail = getErrorMessage(e, "We couldn't restart Shopify setup. Please try again shortly.");
      setRetryFeedback({ storeId, state: "failed", message: detail });
      showStatusCard("error", "Shopify Setup Retry Failed", detail);
    } finally {
      setRetryingStoreIds((current) => current.filter((id) => id !== storeId));
      await fetchStatuses();
      void refetchStates();
      setJourneyRefreshKey((n) => n + 1);
    }
  }

  async function handleReconnect(store: ConnectedStore) {
    if (reconnectingStoreIds.includes(store.id)) return;
    setReconnectingStoreIds(current => [...current, store.id]);
    try {
      const res = await api.get("/shopify/install", { shop: store.shop_domain, store_id: store.id, mode: "reconnect" });
      const targetUrl = (res.data as { redirectUrl?: string })?.redirectUrl;
      if (!targetUrl) throw new Error("Shopify did not return an authorization URL.");
      window.location.assign(targetUrl);
    } catch (error) {
      showStatusCard("error", "Reconnect Could Not Start", getErrorMessage(error, "Reconnect could not be started. Refresh the integration state and try again."));
      setReconnectingStoreIds(current => current.filter(id => id !== store.id));
      await fetchStatuses();
    }
  }

  async function handleApproveCapabilities(store: ConnectedStore, capabilities: string[]) {
    if (reconnectingStoreIds.includes(store.id) || capabilities.length === 0) return;
    setReconnectingStoreIds(current => [...current, store.id]);
    try {
      const result = await startCapabilityAuthorization({ storeId: store.id, shopDomain: store.shop_domain, capabilities, trigger: "merchant", resume: { surface: "integrations" } });
      if (result.kind === "redirect") {
        window.location.assign(result.url);
        return;
      }
      // Already granted, or not offered by Shopify for this store: say so
      // instead of sending the merchant through a pointless approval.
      showStatusCard(
        "success",
        "No Approval Needed",
        result.refused.length
          ? result.refused.map(item => item.explanation || `${capabilityLabel(item.capability)} is not available for this store.`).join(" ")
          : "Revluma already has this access. Retrieval continues automatically.",
      );
      setReconnectingStoreIds(current => current.filter(id => id !== store.id));
      await fetchStatuses();
    } catch (error) {
      showStatusCard("error", "Approval Could Not Start", getErrorMessage(error, "Shopify approval could not be started. Please try again."));
      setReconnectingStoreIds(current => current.filter(id => id !== store.id));
    }
  }

  const handleStoreStatusSynchronized = useCallback(() => {
    suppressNextJourneySyncRef.current = true;
    void fetchStatuses();
    void refetchStates();
    setJourneyRefreshKey((n) => n + 1);
  }, [fetchStatuses, refetchStates]);

  const handleMerchantJourneyRefreshed = useCallback(() => {
    suppressNextJourneySyncRef.current = true;
    void fetchStatuses();
    void refetchStates();
  }, [fetchStatuses, refetchStates]);

  async function handleDisconnectStore(store: ConnectedStore) {
    if (disconnectingStoreIds.includes(store.id)) return;
    setDisconnectingStoreIds((current) => [...current, store.id]);
    try {
      await api.post("/shopify/disconnect", { store_id: store.id });
      setConfirmDisconnectStoreId(null);
      showStatusCard(
        "success",
        "Shopify Store Disconnected",
        `${store.shop_domain} has been disconnected from Revluma. You can reconnect it at any time.`,
        "Got it",
      );
      await fetchStatuses();
      void refetchStates();
      setJourneyRefreshKey((n) => n + 1);
    } catch (error) {
      showStatusCard(
        "error",
        "Disconnect Failed",
        getErrorMessage(error, "Revluma couldn’t disconnect this store right now. Please try again."),
      );
    } finally {
      setDisconnectingStoreIds((current) => current.filter((id) => id !== store.id));
    }
  }

  function handleConnectClick(id: Platform["id"]) {
    if (id === "shopify") setShopifyModalOpen(true);
  }

  async function handleShopifySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!shopDomain.trim()) return;

    let cleanShop = shopDomain.trim();
    if (cleanShop.endsWith(".")) {
      cleanShop = cleanShop.slice(0, -1);
    }
    if (!cleanShop.endsWith(".myshopify.com")) {
      cleanShop = `${cleanShop}.myshopify.com`;
    }

    try {
      const res = await api.get("/shopify/install", { shop: cleanShop });
      const targetUrl = (res.data as { redirectUrl?: string; install_url?: string })?.redirectUrl || (res.data as { install_url?: string })?.install_url;

      if (targetUrl) {
        window.location.href = targetUrl;
      } else {
        throw new Error("No redirect URL returned from the backend");
      }
    } catch (e) {
      console.error("Shopify connect failed", e);
      showStatusCard(
        "error",
        "Shopify Connection Failed",
        getErrorMessage(e, "We couldn't start the Shopify connection. Try Again"),
      );
    }
  }

  const connectedCount = stores.filter(store => store.platform === "shopify" && store.connection_status === "connected").length;
  const anyConnected = connectedCount > 0;
  const fullySetupStores = stores.filter(isStoreSetupComplete);
  const anyFullySetup = fullySetupStores.length > 0;
  const allConnectedStoresReady = stores.filter((store) => store.connection_status === "connected").every(isStoreSetupComplete);
  // Canonical status for the page: green ONLY when the worst server-evaluated
  // state is `connected`. Store records exist but no valid canonical state
  // was served (still loading, request failed, or invalid contract) →
  // fail-closed to `unknown`, never a green "connected".
  const shopifyStatus = states.length
    ? platformStatusFromStates(states, "shopify")
    : anyConnected || stores.length
      ? "unknown"
      : "not_connected";

  return (
    // Task 215 mobile guard: w-full + overflow-x-clip ensure no horizontal
    // page scroll at 320–430px; individual cards use min-w-0/break-words.
    <div className="mx-auto w-full max-w-[1480px] space-y-6 overflow-x-clip">
      <MerchantJourneyStatus refreshTrigger={journeyRefreshKey} onStatusRefreshed={handleMerchantJourneyRefreshed} />
      {/* Page header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="display text-[1.6rem] font-extrabold tracking-tight text-t1 sm:text-[1.85rem]">
            Connect Your Store
          </h1>
          <p className="mt-1 text-[0.85rem] text-t2">
            Connect Shopify to monitor store health, calculate true SKU net profit, and launch Cart Recovery, Watchdog alerts, Discount Shield, and Shopify Flow triggers.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start rounded-full border border-border bg-bg-2 px-3 py-1.5 text-[0.72rem] font-semibold text-t2 sm:self-auto">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: shopifyStatus === "connected" ? "hsl(var(--accent))" : "hsl(var(--t4))" }}
          />
          {loading ? "Checking connections…" : storeLoadError ? "Connection status unavailable" : `${connectedCount} Shopify store${connectedCount === 1 ? "" : "s"} connected`}
        </div>
      </div>

      {/* Active Store Sync & Onboarding Card */}
      {!loading && !storeLoadError && anyConnected && (
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-emerald-500/25 bg-bg-2 p-5 sm:flex-row sm:items-center">
          <div className="space-y-2">
            <div className={cn("inline-flex items-center gap-2 rounded-full px-3 py-1 text-[0.72rem] font-bold uppercase tracking-wider", allConnectedStoresReady ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/10 text-amber-800 dark:text-amber-300")}>
              {allConnectedStoresReady ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Clock className="h-3.5 w-3.5" />}
              {allConnectedStoresReady ? "Store Connections Active" : anyFullySetup ? "Some Stores Ready — Others Need Setup" : "Store Connection Saved — Setup Incomplete"}
            </div>
            <p className="text-[0.82rem] text-t2">
              {anyFullySetup
                ? "Your store connection, required webhooks, and initial sync have been verified."
                : "Your store credentials are saved, but setup is not fully verified yet. Follow the webhook and sync checklist below."}
            </p>
          </div>
          <button
            onClick={() => navigate("/dashboard/rev-intell")}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-[0.82rem] font-bold text-black shadow-md transition-all hover:bg-emerald-400"
          >
            Review operational intelligence
            <ArrowUpRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {storeLoadError && (
        <WorkspaceStatus state="error" title="Saved connections unavailable" message="Revluma couldn’t retrieve your saved store connections. Refresh the list before trying to connect a store again." onRetry={() => void fetchStatuses()} retryLabel={loading ? "Retrying…" : "Retry"} retryDisabled={loading} />
      )}

      {/* No-store warning -> Premium Empty State */}
      {!loading && !storeLoadError && stores.length === 0 && (
        <div className={DESIGN_TOKENS.emptyState.container}>
          <div className={DESIGN_TOKENS.emptyState.iconWrapper}>
            <WifiOff className={DESIGN_TOKENS.emptyState.icon} strokeWidth={1.5} />
          </div>
          <h3 className={DESIGN_TOKENS.emptyState.title}>No Store Connected</h3>
          <p className={DESIGN_TOKENS.emptyState.description}>
            Connect Shopify to sync store data, uncover verified findings, and activate Cart Recovery, Watchdog, Discount Shield, and Flow Triggers.
          </p>
          <button
            onClick={() => handleConnectClick("shopify")}
            className="mt-4 rounded-md bg-[#007FFF] px-6 py-2 font-semibold text-white shadow-md transition-colors hover:bg-[#007FFF]/90"
          >
            Connect Store
          </button>
        </div>
      )}

      {/* Platform cards — side by side */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2" aria-label="Platform integrations">
        {PLATFORMS.filter(platform => platform.id === "shopify").map((platform) => {
          // Canonical, server-evaluated status (worst of the platform's
          // stores); fail-closed to `unknown`. Green only for `connected`.
          const status = shopifyStatus;
          const isConnected = stores.some(store => store.platform === platform.id && store.connection_status === "connected");

          return (
            <div
              key={platform.id}
              className="group relative flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-gray-50 shadow-sm transition-colors hover:border-slate-400 hover:bg-white dark:border-neutral-800 dark:bg-neutral-950 dark:hover:border-neutral-600 dark:hover:bg-neutral-900"
            >
              <div
                className="h-[3px] w-full shrink-0"
                style={{ background: `linear-gradient(90deg, ${platform.accentColor}, transparent)` }}
              />

              <div className="flex flex-1 flex-col gap-5 p-6">
                {/* Header */}
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <LogoTile src={platform.logo} alt={platform.name} />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[1.05rem] font-bold leading-tight text-t1">{platform.name}</h2>
                        {platform.popular && (
                          <span
                            className="rounded-full px-2 py-0.5 text-[0.62rem] font-bold uppercase tracking-[0.06em]"
                            style={{ background: "hsl(var(--accent) / 0.14)", color: "hsl(var(--accent))" }}
                          >
                            Most Popular
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[0.74rem] text-t3">{platform.tagline}</p>
                    </div>
                  </div>
                  {loading ? (
                    <span className="inline-flex items-center gap-2 rounded-full border border-border bg-bg-3 px-3 py-1.5 text-xs font-medium text-t2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking status</span>
                   ) : storeLoadError ? <span className="text-xs font-semibold text-t2">Status unavailable</span> : <IntegrationStatusBadge status={status} previouslySynced={stores.some(store => store.platform === platform.id && Boolean(store.last_synced_at))} />}
                </div>

                {/* Description & Features */}
                {(
                  <>
                    <p className="text-[0.82rem] leading-relaxed text-t2">{platform.description}</p>
                    <div className="grid grid-cols-1 gap-x-3 gap-y-2.5 rounded-xl border border-border bg-glass/[0.015] p-3.5 sm:grid-cols-2">
                      {platform.features.map((f) => (
                        <div key={f} className="flex items-start gap-2 text-[0.76rem] leading-snug text-t2">
                          <CheckCircle2 className="mt-[1px] h-3.5 w-3.5 shrink-0" style={{ color: platform.accentColor }} />
                          {f}
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {!loading && !storeLoadError && platform.id === "shopify" && stores
                  .filter((store) => store.platform === "shopify")
                  .map((store) => {
                    const isRetrying = retryingStoreIds.includes(store.id) || store.setup_status === "in_progress";
                    const setupDone = isStoreSetupComplete(store);
                    // Canonical per-store state (worst case: polled states, then
                    // the store list's additive block). Fail-closed to `unknown`.
                    const storeState =
                      byStoreId.get(store.id)?.overall_status ??
                      normalizeIntegrationState(store.integration_state)?.overall_status ??
                      "unknown";
                    const details = store.webhook_details ?? [];
                    const topics = [
                      ["APP_UNINSTALLED", "App uninstalled"],
                      ["ORDERS_CREATE", "Order created"],
                      ["ORDERS_UPDATED", "Order updated"],
                      ["ORDERS_CANCELLED", "Order cancelled"],
                      ["ORDERS_DELETE", "Order deleted"],
                      ["CUSTOMERS_CREATE", "Customer created"],
                      ["CUSTOMERS_UPDATE", "Customer updated"],
                      ["CHECKOUTS_CREATE", "Checkout created"],
                      ["CHECKOUTS_UPDATE", "Checkout updated"],
                      ["PRODUCTS_CREATE", "Product created"],
                      ["PRODUCTS_UPDATE", "Product updated"],
                      ["PRODUCTS_DELETE", "Product deleted"],
                    ] as const;
                    const registeredCount = details.filter((item) => item.status === "registered").length;
                    const failedCount = details.filter((item) => item.status === "failed").length;
                    const runningCount = details.filter((item) => item.status === "running").length;
                    const syncRunning = store.diagnostics?.synchronization.status === "running" || store.status === "syncing";
                    const syncFailed = store.diagnostics?.synchronization.status === "failed" || store.status === "error";
                    const health = store.data_health ?? null;
                    const needsReconnect = store.reconnect_eligible === true || store.diagnostic?.reconnect_eligible === true || health?.merchant_action?.kind === "reconnect";
                    const permissionAction = health?.merchant_action?.kind === "grant_permission" ? health.merchant_action : null;
                    const recovering = store.setup_status === "recovering";
                    const optionalPermissions = health?.optional_permissions ?? [];
                    const heading = setupDone ? "Your store is ready!" : needsReconnect ? "Shopify reconnect required" : permissionAction ? "Shopify approval needed" : recovering ? "Refreshing your store data" : failedCount > 0 || store.setup_status === "failed" ? "Setup needs attention" : isRetrying ? "Getting your store ready..." : "Shopify setup";
                    const rowDetail = (topic: string) => details.find((item) => item.topic === topic);
                    const rowState = (topic: string) => rowDetail(topic)?.status ?? "unknown";
                    return (
                      <Fragment key={store.id}>
                        <div key={store.id} className="mt-3 rounded-2xl border border-slate-200 bg-white px-4 py-5 text-slate-900 shadow-sm dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-100 sm:px-6">
                          <div className="flex items-center justify-between gap-3">
                            <p className="truncate text-xs font-medium text-slate-500 dark:text-neutral-400">{store.shop_domain}</p>
                            <IntegrationStatusBadge status={storeState} size="sm" previouslySynced={Boolean(store.last_synced_at)} />
                          </div>
                          <h3 className="mt-1 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">{heading}</h3>
                          {store.diagnostic && store.diagnostic.reason_code !== "CONNECTED" && !(setupDone && store.diagnostic.reason_code === "UNKNOWN") && (
                            <div role={store.diagnostic.severity === "error" ? "alert" : "status"} className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
                              <p>{store.diagnostic.explanation}</p>
                              <p className="mt-1 text-xs opacity-80">Reason: {store.diagnostic.reason_code}. {store.diagnostic.reconnect_eligible ? "Merchant reconnect is available." : store.diagnostic.retry_eligible ? "A bounded retry is available." : "No automatic recovery is claimed."}</p>
                            </div>
                          )}
                          <p className="mt-1 text-sm text-slate-500 dark:text-neutral-400">{setupDone ? `Your store is connected, all required webhooks are registered, and initial synchronization is complete.${store.sync_refreshing ? " Revluma is refreshing your store data in the background; everything already retrieved stays available." : ""}` : permissionAction ? `Rev needs read access to ${(permissionAction.capabilities ?? []).map(capabilityLabel).join(", ")}. Revluma asks Shopify only for what is missing and resumes automatically after you approve.` : recovering ? "Shopify did not return some data on the last attempt. Revluma is retrying automatically. Nothing is needed from you, and Rev's answers say which data is affected." : isRetrying ? "Connecting your store and configuring its webhook subscriptions." : store.setup_status === "failed" || failedCount > 0 ? "Webhook registration or initial synchronization needs attention." : "Store setup is in progress or awaiting verification."}</p>
                          {setupDone && store.sync_status === "complete_with_limitations" && (health?.limitations?.length ?? 0) > 0 && (
                            <details className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-600 dark:border-neutral-800 dark:bg-neutral-900/40 dark:text-neutral-300">
                              <summary className="cursor-pointer font-medium">Data Rev can't use yet ({health?.limitations?.length})</summary>
                              <ul className="mt-2 list-disc space-y-0.5 pl-4">
                                {health?.limitations?.slice(0, 12).map((item) => <li key={item}>{item}</li>)}
                              </ul>
                              <p className="mt-2 opacity-80">Your sales, product, customer and inventory data are complete. Rev mentions these gaps only when a question depends on them.</p>
                            </details>
                          )}
                          {setupDone && optionalPermissions.length > 0 && (
                            <p className="mt-2 text-xs text-slate-500 dark:text-neutral-400">
                              Optional: approve read access to {optionalPermissions.map(capabilityLabel).join(", ")} to let Rev answer questions about them.{" "}
                              <button type="button" disabled={reconnectingStoreIds.includes(store.id)} onClick={() => void handleApproveCapabilities(store, optionalPermissions)} className="font-semibold text-[#007FFF] underline underline-offset-2 disabled:opacity-60">Review in Shopify</button>
                            </p>
                          )}
                          <div className="mt-5 flex flex-wrap gap-2">
                            {!needsReconnect && permissionAction && (
                              <button type="button" onClick={() => void handleApproveCapabilities(store, permissionAction.capabilities ?? [])} disabled={reconnectingStoreIds.includes(store.id)} className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#007FFF] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#007FFF]/90 disabled:opacity-60">
                                {reconnectingStoreIds.includes(store.id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plug className="h-4 w-4" />}
                                {reconnectingStoreIds.includes(store.id) ? "Opening Shopify…" : "Approve access in Shopify"}
                              </button>
                            )}
                            {needsReconnect && (
                              <button type="button" onClick={() => void handleReconnect(store)} disabled={reconnectingStoreIds.includes(store.id)} className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#007FFF] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#007FFF]/90 disabled:opacity-60">
                                {reconnectingStoreIds.includes(store.id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plug className="h-4 w-4" />}
                                {reconnectingStoreIds.includes(store.id) ? "Starting secure reconnect…" : "Reconnect Shopify"}
                              </button>
                            )}
                            <button type="button" onClick={() => setWebhookDetailsStoreId(store.id)} className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100">View diagnostics</button>
                            {store.connection_status === "connected" && !isSupportMode() && (
                              confirmDisconnectStoreId === store.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleDisconnectStore(store)}
                                    disabled={disconnectingStoreIds.includes(store.id)}
                                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                                  >
                                    {disconnectingStoreIds.includes(store.id) && <Loader2 className="h-4 w-4 animate-spin" />}
                                    {disconnectingStoreIds.includes(store.id) ? "Disconnecting…" : "Confirm disconnect"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDisconnectStoreId(null)}
                                    disabled={disconnectingStoreIds.includes(store.id)}
                                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDisconnectStoreId(store.id)}
                                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-200 bg-white px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:bg-neutral-900 dark:text-red-300 dark:hover:bg-red-950/30"
                                >
                                  Disconnect
                                </button>
                              )
                            )}
                          </div>
                          {!setupDone && !needsReconnect && !permissionAction && !recovering && store.connection_status === "connected" && (
                            <button type="button" onClick={() => { setWebhookDetailsStoreId(store.id); void handleRetryStoreSetup(store.id); }} disabled={isRetrying}
                              className="mt-5 inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-100 disabled:cursor-wait disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800">
                              {isRetrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUpRight className="h-4 w-4" />}
                              {isRetrying ? "Setup running" : "Retry setup"}
                            </button>
                          )}
                          {/* Task 215 — authoritative sync-progress + idempotent
                              retry. A pure consumer of the backend contract;
                              mobile-first (no overflow, stacked, touch targets). */}
                          <SyncProgressCard
                            storeId={store.id}
                            previouslySynced={Boolean(store.last_synced_at)}
                            onReconnect={() => void handleReconnect(store)}
                            onSyncSettled={handleStoreStatusSynchronized}
                            className="mt-5 rounded-2xl border border-slate-200 bg-slate-50/60 p-4 dark:border-neutral-800 dark:bg-neutral-900/30"
                          />
                          {store.connection_status === "connected" && (
                            <StoreConnectionCheck
                              storeId={store.id}
                              onReconnect={() => void handleReconnect(store)}
                              onRetrySync={() => void handleRetryStoreSetup(store.id)}
                              onAuthorizationInvalidated={handleStoreStatusSynchronized}
                            />
                          )}
                          {/*
                            Storefront insight is a first-class part of setup, not a
                            diagnostic. It lived inside the "Shopify setup" modal until
                            now, which is why the pixel was installed on zero stores:
                            the only control that enables checkout-step evidence was
                            three disclosures deep. Placement is pinned by a test.
                          */}
                          {store.connection_status === "connected" && (
                            <StorePixelCard
                              storeId={store.id}
                              onReconnect={() => void handleReconnect(store)}
                              className="mt-5"
                            />
                          )}
                        </div>
                        {webhookDetailsStoreId === store.id && createPortal(
                          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Shopify setup details">
                            <div className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto">
                              <button type="button" onClick={() => setWebhookDetailsStoreId(null)} aria-label="Cancel and close setup details" className="mb-3 inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800">
                                <X className="h-4 w-4" /> Cancel
                              </button>
                              <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-5 text-slate-900 shadow-sm dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-100 sm:px-6">
                        <div className="mx-auto w-full max-w-xl">
                          <p className="truncate text-xs font-medium text-slate-500 dark:text-neutral-400">{store.shop_domain}</p>
                          <h3 className="mt-1 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">{heading}</h3>
                          <p className="mt-1 text-sm text-slate-500 dark:text-neutral-400">
                            {setupDone ? "Your Shopify store is connected and synchronized." : "Connecting your store and configuring its webhook subscriptions."}
                          </p>
                          <div className="mt-5 mb-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-neutral-400">
                            <span>{registeredCount} of {store.webhooks_required ?? 12} webhooks provider-verified</span>
                            <span>Initial sync: {store.diagnostics?.synchronization.status || (store.last_synced_at ? "historical completion recorded" : "pending")}</span>
                            {runningCount > 0 && <span className="font-medium text-teal-700 dark:text-teal-400">{runningCount} in progress</span>}
                            {failedCount > 0 && <span className="font-medium text-red-600 dark:text-red-400">{failedCount} failed</span>}
                          </div>
                          <ol className="relative">
                            {topics.map(([topic, label], index) => {
                              const status = rowState(topic);
                              const registered = status === "registered";
                              const failed = status === "failed";
                              const running = status === "running";
                              const detail = rowDetail(topic);
                              const notAttempted = status === "not_attempted";
                              const lineDone = registered;
                              return (
                                <li key={topic} className="relative flex min-h-[66px] gap-3 sm:gap-4">
                                  {index < topics.length - 1 && (
                                    <span aria-hidden="true" className={cn("absolute left-[13px] top-7 h-[calc(100%-7px)] w-px", lineDone ? "bg-emerald-500/60" : "bg-slate-200 dark:bg-neutral-700")} />
                                  )}
                                  <span aria-label={registered ? "Successful" : failed ? "Failed" : running ? "Running" : notAttempted ? "Not attempted" : "Pending"} className={cn("relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border bg-slate-50 dark:bg-neutral-950", registered ? "border-emerald-600 bg-emerald-600 text-white dark:bg-emerald-600" : failed ? "border-red-500 text-red-600 dark:text-red-400" : running ? "border-teal-600 text-teal-700 dark:text-teal-400" : "border-slate-300 text-slate-400 dark:border-neutral-600")}>
                                    {registered ? <CheckCircle2 className="h-4 w-4" /> : failed ? <X className="h-4 w-4" /> : running ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <span className="h-2 w-2 rounded-full bg-current opacity-50" />}
                                  </span>
                                  <div className="min-w-0 flex-1 pb-5">
                                    <p className={cn("text-sm font-medium", registered ? "text-emerald-700 dark:text-emerald-400" : failed ? "text-red-700 dark:text-red-400" : running ? "font-semibold text-slate-900 dark:text-white" : "text-slate-500 dark:text-neutral-400")}>{label}</p>
                                    <p className={cn("mt-0.5 break-words text-xs", registered ? "text-emerald-700/80 dark:text-emerald-400/80" : failed ? "text-red-600 dark:text-red-400" : running ? "text-teal-700 dark:text-teal-400" : "text-slate-400 dark:text-neutral-500")}>
                                      {registered ? `Provider registration verified. Delivery: ${detail?.delivery?.status || "no evidence"}.` : failed ? (detail?.error || "Registration failed. Check server diagnostics and retry setup.") : running ? "Registration in progress" : notAttempted ? "Missing or not attempted" : "Provider verification unavailable; registration is not claimed healthy"}
                                    </p>
                                  </div>
                                </li>
                              );
                            })}
                            <li className="relative flex gap-3 sm:gap-4">
                              <span aria-hidden="true" className={cn("relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border bg-slate-50 dark:bg-neutral-950", store.last_synced_at ? "border-emerald-600 bg-emerald-600 text-white dark:bg-emerald-600" : syncFailed ? "border-red-500 text-red-600 dark:text-red-400" : syncRunning ? "border-teal-600 text-teal-700 dark:text-teal-400" : "border-slate-300 text-slate-400 dark:border-neutral-600")}>
                                {store.last_synced_at ? <CheckCircle2 className="h-4 w-4" /> : syncFailed ? <X className="h-4 w-4" /> : syncRunning ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Clock className="h-4 w-4" />}
                              </span>
                              <div className="min-w-0 flex-1 pb-2">
                                <p className={cn("text-sm font-medium", store.last_synced_at ? "text-emerald-700 dark:text-emerald-400" : syncFailed ? "text-red-700 dark:text-red-400" : syncRunning ? "font-semibold text-slate-900 dark:text-white" : "text-slate-500 dark:text-neutral-400")}>Synchronizing store data</p>
                                <p className={cn("mt-0.5 break-words text-xs", syncFailed ? "text-red-600 dark:text-red-400" : "text-slate-400 dark:text-neutral-500")}>{store.last_synced_at ? `Completed ${new Date(store.last_synced_at).toLocaleString()}` : syncFailed ? "Initial synchronization failed. Check server diagnostics." : syncRunning ? "Initial synchronization in progress" : "Initial sync pending"}</p>
                              </div>
                            </li>
                          </ol>
                          <section aria-label="Resource synchronization" className="mt-5 rounded-xl border border-slate-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
                            <h4 className="text-sm font-semibold">Resource coverage</h4>
                            <p className="mt-1 text-xs text-slate-500">Counts are recorded execution results, not progress estimates. Required resources must complete pagination before initial sync is complete.</p>
                            <ul className="mt-3 space-y-2">
                              {(store.diagnostics?.synchronization.resources || []).map(resource => (
                                <li key={resource.resource} className="flex items-start justify-between gap-3 text-xs">
                                  <span className="font-medium">{resourceName(resource.resource)}{resource.required ? " · required" : " · optional"}</span>
                                  <span className="text-right text-slate-500">{resourceLanguage(resource.status, resource.error_code).label}{resource.retrieved_record_count !== null ? ` · ${resource.retrieved_record_count} retrieved` : ""}</span>
                                </li>
                              ))}
                            </ul>
                          </section>
                          {retryFeedback?.storeId === store.id && (
                            <p role={retryFeedback.state === "failed" ? "alert" : "status"} className={cn("mt-4 rounded-lg border p-3 text-xs leading-relaxed", retryFeedback.state === "success" ? "border-emerald-500/25 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300" : retryFeedback.state === "failed" ? "border-red-500/25 bg-red-500/5 text-red-700 dark:text-red-300" : "border-slate-200 bg-white text-slate-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300")}>{retryFeedback.message}</p>
                          )}
                          {!setupDone && store.connection_status === "connected" && (
                            <button
                              type="button"
                              onClick={() => void handleRetryStoreSetup(store.id)}
                              disabled={isRetrying}
                              className="mt-5 inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-100 disabled:cursor-wait disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
                            >
                              {isRetrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUpRight className="h-4 w-4" />}
                              {isRetrying ? "Setup running" : "Retry setup"}
                            </button>
                          )}
                        </div>
                      </div>
                            </div>
                          </div>, document.body)}
                      </Fragment>
                    );
                  })}
                {/* Actions */}
                {(
                  <div className="mt-auto flex items-center gap-2 pt-1">
                    {loading ? (
                      <div className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-border bg-bg-3 py-2.5 text-xs text-t2"><Loader2 className="h-4 w-4 animate-spin" /> Loading saved connection…</div>
                    ) : storeLoadError ? (
                      <p className="text-sm text-t2">Retry the store list to verify your connection.</p>
                    ) : isConnected ? (
                      <button
                        onClick={() => setWebhookDetailsStoreId(stores.find(item => item.platform === platform.id && item.connection_status === "connected")?.id ?? null)}
                        className="flex flex-1 items-center justify-center gap-2 rounded-md border border-border bg-glass/[0.035] py-2 text-[0.82rem] font-semibold text-t1 transition-colors hover:border-border-md hover:bg-glass/[0.06]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" style={{ color: "hsl(var(--accent))" }} />
                        Review connection details
                      </button>
                    ) : (
                      <button
                        onClick={() => handleConnectClick(platform.id)}
                        className={`flex flex-1 items-center justify-center gap-2 rounded-md py-2.5 text-[0.82rem] transition-opacity hover:opacity-90 ${DESIGN_TOKENS.buttonPrimary}`}
                      >
                        <Plug className="h-3.5 w-3.5" />
                        Connect {platform.name}
                      </button>
                    )}
                    <a
                      href={platform.docsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`${platform.name} developer docs`}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-glass/[0.025] text-t3 transition-colors hover:border-border-md hover:text-t1"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </section>

      {/* Shared accessible dialog: labelled, keyboard-trapped and focus-restoring. */}
      <Dialog open={shopifyModalOpen} onOpenChange={setShopifyModalOpen}>
        <DialogContent className="max-w-[400px] rounded-2xl border-border bg-bg text-t1" aria-describedby="shopify-domain-description">
          <div className="flex items-center gap-3 pr-8">
            <LogoTile src={shopifyLogo} alt="" size={10} />
            <div><DialogTitle>Connect Shopify</DialogTitle><DialogDescription id="shopify-domain-description">Enter your store domain. You’ll review access on Shopify before connecting.</DialogDescription></div>
          </div>
          <form onSubmit={handleShopifySubmit} className="space-y-4">
            {scannedCustomDomain && (
              <p className="rounded-lg border border-border bg-bg-2 px-3 py-2 text-xs leading-relaxed text-t2" role="status">
                Scanned <span className="font-semibold text-t1">{scannedCustomDomain}</span> — enter your store&apos;s{" "}
                <span className="font-mono text-t1">.myshopify.com</span> handle below (found in Shopify Admin → Settings → Domains).
              </p>
            )}
            <div className="space-y-2">
              <label htmlFor="shopify-domain" className="flex items-center gap-1.5 text-sm font-medium text-t2">Shopify store domain<FieldInfo title="Shopify store domain"><p>The subdomain shown in Shopify Admin before <span className="text-t1">.myshopify.com</span>.</p><p>Find it in Shopify Admin → Settings → Domains.</p></FieldInfo></label>
              <div className="relative"><input id="shopify-domain" name="shopify-domain" type="text" autoComplete="off" placeholder="mystore" required className={cn(workspaceDesign.control.input, workspaceDesign.focus, "w-full bg-bg-3 pl-3 pr-[110px] text-t1")} value={shopDomain} onChange={event => setShopDomain(event.target.value.replace(".myshopify.com", ""))} /><span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-t3">.myshopify.com</span></div>
            </div>
            <button type="submit" disabled={!shopDomain.trim()} className={cn(workspaceDesign.control.primary, workspaceDesign.focus, "w-full")}>Continue to Shopify</button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Connect success/failure feedback */}
      <GlassmorphismCard
        isOpen={statusCard.open}
        type={statusCard.type}
        title={statusCard.title}
        message={statusCard.message}
        buttonText={statusCard.buttonText}
        onClose={closeStatusCard}
      />

      {/* Coming soon */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <p className="text-[0.72rem] font-bold uppercase tracking-[0.11em] text-t4">
            More platforms — coming in Phase 2
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {COMING_SOON.map((p) => (
            <div
              key={p.name}
              className="group relative flex items-center gap-3 overflow-hidden rounded-xl border border-slate-200 bg-gray-50 px-4 py-3.5 shadow-sm transition-all hover:border-slate-400 hover:bg-white dark:border-neutral-800 dark:bg-neutral-950 dark:hover:border-neutral-600 dark:hover:bg-neutral-900"
            >
              {p.logo ? (
                <LogoTile src={p.logo} alt={p.name} size={10} />
              ) : (
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl"
                  style={{ background: `${p.accentColor}14`, border: `1px solid ${p.accentColor}30` }}
                >
                  {p.icon && <p.icon className="h-4 w-4" style={{ color: p.accentColor }} />}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-[0.85rem] font-semibold text-t1">{p.name}</p>
                <p className="truncate text-[0.68rem] text-t3">{p.tagline}</p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border-md bg-bg-3 px-2 py-1 text-[0.62rem] font-bold uppercase tracking-[0.05em] text-t3">
                <Clock className="h-2.5 w-2.5" />
                Soon
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Footer note */}
      <div className="flex items-center justify-center gap-2 pb-6 pt-2 text-[0.72rem] text-t4">
        <ShieldCheck className="h-3 w-3" />
        All store connections are encrypted in transit and at rest.
        <a
          href="https://getrevluma.com/pages/privacyPolicy#security"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 font-medium text-t3 hover:text-t1"
        >
          Learn more <ArrowUpRight className="h-2.5 w-2.5" />
        </a>
      </div>
    </div>
  );
}
