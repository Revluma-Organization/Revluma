import { Outlet, useLocation, useSearchParams } from "react-router-dom";
import { SubscriptionBanner } from "@/components/billing/SubscriptionBanner";
import { useSubscriptionState, WorkspaceSubscriptionContext } from "@/hooks/useSubscriptionState";
import { motion, AnimatePresence } from "framer-motion";
import { Search, Bell, Sparkles, Compass } from "lucide-react";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { CommandPalette } from "./CommandPalette";
import { NotificationsPanel } from "./NotificationsPanel";
import { CopilotPanel } from "./CopilotPanel";
import { ProductTour } from "./ProductTour";
import { useEffect, useMemo } from "react";
import { useUI } from "@/store/ui";
import { useRegisterCommands } from "@/store/commandRegistryStore";
import type { PaletteCommand } from "@/lib/commandPalette/types";
import { shell } from "@/components/command-center/tokens";
import { resolveSettingsCrumbs } from "@/data/settingsNav";

const SECTION_TITLES: Record<string, string> = {
  "/dashboard/overview": "Overview",
  "/dashboard/brief": "Today's Brief",
  "/dashboard/performance": "Store Performance",
  "/dashboard/rev-intell": "Rev Intelligence",
  "/dashboard/settings": "Settings",
  "/dashboard/intelligence": "Intelligence",
  "/dashboard/watchdog": "Watchdog & Fixes",
  "/dashboard/cart-recovery": "Cart Recovery",
  "/dashboard/campaigns": "Campaigns",
  "/dashboard/customers": "Customers",
  "/dashboard/analytics": "Analytics",
  "/dashboard/integrations": "Integrations",
  "/dashboard/payout-reports": "Payout Reports",
  "/dashboard/beta": "Beta Features",
};

// Breadcrumb titles for the `?section=` overview views. These are anchors, not
// routes, so the title comes from the query string.
//
// `priority` is deliberately absent: it is the priority queue inside the
// Command Center, not a separate destination, so the breadcrumb should say
// "Overview" — the page you are actually on.
const SECTION_VIEW_TITLES: Record<string, string> = {
  signals: "Signals",
};

export function resolveSectionTitle(basePath: string, section: string | null): string {
  if (basePath === "/dashboard/overview" && section && SECTION_VIEW_TITLES[section]) {
    return SECTION_VIEW_TITLES[section];
  }
  return SECTION_TITLES[basePath] ?? "Overview";
}

export function DashboardLayout() {
  const { startTour, setCmdOpen, setNotifOpen, setCopilotOpen } = useUI();
  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();
  // Use basePath for animation key to prevent re-mounting the entire layout for nested routes
  const basePath = pathname.split('/').slice(0, 3).join('/');

  const globalCommands = useMemo<PaletteCommand[]>(() => [
    {
      id: "layout-open-palette",
      title: "Open Command Palette",
      description: "Search pages, actions, and tools instantly",
      category: "actions",
      icon: Search,
      shortcut: "⌘K",
      keywords: ["search", "palette", "jump", "find"],
      aliases: ["global search", "quick search"],
      perform: ({ close }) => { setCmdOpen(true); close(); },
    },
    {
      id: "layout-open-notifications",
      title: "View Notifications",
      description: "Open your inbox and activity feed",
      category: "actions",
      icon: Bell,
      shortcut: "⌘⇧N",
      keywords: ["notifications", "alerts", "inbox"],
      aliases: ["alerts", "messages"],
      perform: ({ close }) => { setNotifOpen(true); close(); },
    },
    {
      id: "layout-open-copilot",
      title: "Ask Revluma Copilot",
      description: "Open the AI assistant with your current context",
      category: "ai",
      icon: Sparkles,
      shortcut: "⌘⇧A",
      keywords: ["ai", "copilot", "assistant", "chat"],
      aliases: ["intelligence", "ask ai"],
      perform: ({ close }) => { setCopilotOpen(true); close(); },
    },
    {
      id: "layout-start-tour",
      title: "Take a Product Tour",
      description: "Launch the guided onboarding walkthrough",
      category: "actions",
      icon: Compass,
      shortcut: "⌘⇧T",
      keywords: ["tour", "onboarding", "walkthrough", "guide"],
      aliases: ["guided tour"],
      perform: ({ close }) => { startTour(); close(); },
    },
  ], [setCmdOpen, setNotifOpen, setCopilotOpen, startTour]);

  useRegisterCommands(globalCommands);

  // Auto-start tour for first-time visitors on the Overview page
  useEffect(() => {
    if (pathname !== "/dashboard/overview") return;
    if (typeof window === "undefined") return;
    if (localStorage.getItem("rv_tour_done") === "true" || localStorage.getItem("revluma_tour_completed") === "true") return;
    const t = window.setTimeout(() => startTour(), 700);
    return () => window.clearTimeout(t);
  }, [pathname, startTour]);

  const subscription = useSubscriptionState();
  const commandCenter = basePath === "/dashboard/overview";
  return (
    <WorkspaceSubscriptionContext.Provider value={subscription}>
    <div className="app-h flex w-full overflow-hidden bg-bg">
      <Sidebar />
      <main tabIndex={-1} className={`cc-scroll flex min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden ${commandCenter ? `bg-dc-surface text-dc-on-surface ${shell.workspace} dark:bg-black dark:text-ink` : "bg-bg"}`}>
        <Topbar section={resolveSectionTitle(basePath, searchParams.get("section"))} crumbs={resolveSettingsCrumbs(pathname)} lightWorkspace={commandCenter} />
        <div className={commandCenter ? pathname === "/dashboard/overview" ? "px-4 py-6 pb-6 sm:px-6 sm:py-7 sm:pb-6 lg:px-8 lg:py-8 lg:pb-6" : "px-4 py-6 sm:px-6 sm:py-7 lg:px-8 lg:py-8" : "px-3 py-5 sm:px-6 sm:py-6 lg:px-8"}>
          {/* Renders nothing for an active plan or an early trial. Mounted here
              rather than in settings because the merchant who never opens
              settings is the one who gets surprised by the read-only state. */}
          <SubscriptionBanner snapshot={subscription?.snapshot} />
          <AnimatePresence mode="wait">
            <motion.div
              key={basePath}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
            >
              <Outlet />
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
      <CommandPalette />
      <NotificationsPanel />
      <CopilotPanel />
      <ProductTour />
    </div>
    </WorkspaceSubscriptionContext.Provider>
  );
}
