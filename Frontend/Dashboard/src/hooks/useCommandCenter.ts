import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/authStore";
import type { CommandCenterData, CommandCenterResponse } from "@/components/command-center/types";
import { parseCommandCenterResponse } from "@/lib/commandCenterContract";
import {
  COMMAND_CENTER_TIMEOUT_MS,
  classifyCommandCenterFailure,
  createTimedAbortController,
  type CommandCenterFailure,
} from "@/lib/commandCenterError";
import type { ReportingPeriodKey } from "@/lib/overviewReporting";

const REFRESH_MS = 60_000;

export interface CommandCenterState {
  data: CommandCenterData | null;
  loading: boolean;
  refreshing: boolean;
  /** Classified failure of the briefing request; null when healthy. */
  failure: CommandCenterFailure | null;
  /** The `retrieved_at` of the last successful snapshot, for stale display. */
  lastSuccessfulAt: string | null;
  /** Polite live-region text for background refresh outcomes (announced once each). */
  announcement: string | null;
  /** Explicitly selected store within the active workspace (null = primary store). */
  selectedStoreId: string | null;
  /** Selected reporting window applied consistently across the overview. */
  selectedPeriod: ReportingPeriodKey;
  selectStore: (storeId: string) => void;
  selectPeriod: (period: ReportingPeriodKey) => void;
  refetch: (background?: boolean) => Promise<void>;
}

/** One in-flight request per mounted consumer; obsolete store/session reads abort. */
export function useCommandCenter(): CommandCenterState {
  const organizationId = useAuthStore(state => state.user?.tenant_id || null);
  const [data, setData] = useState<CommandCenterData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failure, setFailure] = useState<CommandCenterFailure | null>(null);
  const [lastSuccessfulAt, setLastSuccessfulAt] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null);
  const [selectedPeriod, setSelectedPeriod] = useState<ReportingPeriodKey>("7d");
  const abortRef = useRef<{ controller: AbortController; clear: () => void } | null>(null);
  const mountedRef = useRef(true);
  const prevSelectionRef = useRef<{ orgId: string | null; storeId: string | null; period: ReportingPeriodKey }>({
    orgId: organizationId,
    storeId: null,
    period: "7d",
  });

  const refetch = useCallback(async (background = false) => {
    abortRef.current?.clear();
    abortRef.current?.controller.abort();
    const { controller, clear, timedOut } = createTimedAbortController(COMMAND_CENTER_TIMEOUT_MS);
    abortRef.current = { controller, clear };
    if (background) { setRefreshing(true); } else { setLoading(true); setFailure(null); }
    try {
      const params: Record<string, unknown> = { signal: controller.signal };
      if (selectedStoreId) params.storeId = selectedStoreId;
      if (selectedPeriod !== "7d") params.period = selectedPeriod;
      const result = await api.get<CommandCenterResponse>("/rev/command-center", params);
      if (controller.signal.aborted || !mountedRef.current) return;
      const next = parseCommandCenterResponse(result.data, organizationId);
      if (!next) {
        setFailure({ kind: "invalid_contract", retryAfterSeconds: null, backendMessage: null });
        if (background) setAnnouncement("The refresh failed: the server response was not usable. The last successful briefing is still shown.");
        return;
      }
      setData(next);
      setFailure(null);
      setLastSuccessfulAt(next.retrieved_at ?? null);
      if (background) {
        const when = next.retrieved_at ? new Date(next.retrieved_at).toLocaleTimeString() : "";
        setAnnouncement(when ? `Briefing refreshed at ${when}.` : "Briefing refreshed.");
      }
    } catch (reason) {
      // A timed-out request may settle after a newer request has started.
      // Its error and lifecycle flags must not affect the newer request.
      if (abortRef.current?.controller !== controller) return;
      if (controller.signal.aborted) {
        if (timedOut() && mountedRef.current) {
          // We aborted it ourselves for being too slow: that is a timeout, not a success.
          setFailure({ kind: "timeout", retryAfterSeconds: null, backendMessage: null });
          if (background) setAnnouncement("The refresh timed out. The last successful briefing is still shown.");
        }
        return; // Plain abort (superseded/unmount): ignore.
      }
      if (!mountedRef.current) return;
      const classified = classifyCommandCenterFailure(reason);
      setFailure(classified);
      if (background) {
        setAnnouncement("The refresh failed. Showing the last successful briefing instead of new data.");
      }
    } finally {
      clear();
      // A timeout abort ends this request's lifecycle too (the timer was this
      // request's own); only superseded/unmount aborts are ignored.
      if (mountedRef.current && abortRef.current?.controller === controller && (timedOut() || !controller.signal.aborted)) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [organizationId, selectedStoreId, selectedPeriod]);

  const selectStore = useCallback((storeId: string) => {
    setSelectedStoreId((current) => (current === storeId ? current : storeId));
  }, []);

  const selectPeriod = useCallback((period: ReportingPeriodKey) => {
    setSelectedPeriod((current) => (current === period ? current : period));
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const prev = prevSelectionRef.current;
    const orgChanged = prev.orgId !== organizationId;
    const storeChanged = prev.storeId !== selectedStoreId;
    const periodOnlyChanged = !orgChanged && !storeChanged && prev.period !== selectedPeriod;
    prevSelectionRef.current = { orgId: organizationId, storeId: selectedStoreId, period: selectedPeriod };

    if (orgChanged) {
      setSelectedStoreId(null);
      setSelectedPeriod("7d");
    }

    if (periodOnlyChanged) {
      void refetch(true);
    } else {
      // Clear previous tenant or store immediately so another merchant/store's
      // figures never remain visible under a newly selected store context.
      setData(null);
      setFailure(null);
      setAnnouncement(null);
      setLastSuccessfulAt(null);
      setLoading(true);
      void refetch(false);
    }

    // A hidden tab keeps its interval: a dashboard left open overnight polls
    // Render (and Supabase) every 60s for data nobody is reading. Skip the tick
    // while the document is hidden; the focus listener catches up on return.
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refetch(true);
    }, REFRESH_MS);
    const onFocus = () => void refetch(true);
    window.addEventListener("focus", onFocus);
    return () => {
      mountedRef.current = false;
      abortRef.current?.clear();
      abortRef.current?.controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
    // lastSuccessfulAt intentionally not a dependency: workspace, store, and
    // reporting period are the only inputs that should restart the lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refetch, organizationId, selectedStoreId, selectedPeriod]);

  const scopedData = organizationId && data?.context.organization_id !== organizationId ? null : data;
  return {
    data: scopedData,
    loading,
    refreshing,
    failure,
    lastSuccessfulAt,
    announcement,
    selectedStoreId,
    selectedPeriod,
    selectStore,
    selectPeriod,
    refetch,
  };
}
