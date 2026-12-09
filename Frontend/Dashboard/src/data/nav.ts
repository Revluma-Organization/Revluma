import {
  LayoutGrid, Sparkles, ShoppingCart, Mail, Users,
  BarChart3, Plug, Layers, FileText, TrendingUp, Receipt, Radio, type LucideIcon,
} from "lucide-react";

export interface NavItem {
  group: string;
  label: string;
  to: string;
  icon: LucideIcon;
  badge?: { text: string; tone: "new" | "beta" | "count" };
  description?: string;
  /** Aliases / synonyms so fuzzy search finds this page from related terms. */
  keywords?: string[];
  /** Use a custom image instead of a Lucide icon */
  useCustomIcon?: boolean;
}

export const NAV: NavItem[] = [
  {
    group: "Core", label: "Command Center", to: "/dashboard/overview", icon: LayoutGrid,
    description: "Your store's live performance at a glance",
    keywords: ["home", "dashboard", "summary", "kpis"],
  },
  {
    group: "Core", label: "Today's Brief", to: "/dashboard/brief", icon: FileText,
    description: "What happened today, and what it means",
    keywords: ["brief", "today", "daily", "summary", "developments", "digest"],
  },
  {
    group: "Core", label: "Store Performance", to: "/dashboard/performance", icon: TrendingUp,
    description: "Revenue, orders and what is driving the change",
    keywords: ["performance", "revenue", "sales", "orders", "conversion", "aov", "trend"],
  },
  {
    group: "Core", label: "True Net Profit", to: "/dashboard/net-profit", icon: BarChart3,
    badge: { text: "COGS", tone: "new" },
    description: "True contribution margin using Shopify unitCost, shipping & ad spend",
    keywords: ["net profit", "margin", "cogs", "unit cost", "ad spend", "profitability", "sku"],
  },
  {
    group: "Intelligence", label: "Rev Intell", to: "/dashboard/rev-intell", icon: Sparkles,
    badge: { text: "AI", tone: "new" },
    description: "Your autonomous AI business intelligence advisor",
    keywords: ["ai", "intelligence", "chat", "rev", "advisor", "insights", "revenue"],
    useCustomIcon: true,
  },
  {
    group: "Operations", label: "Cart Recovery", to: "/dashboard/cart-recovery", icon: ShoppingCart,
    description: "Abandoned cart recovery sequences",
    keywords: ["abandoned", "carts", "recovery", "sequences", "checkout"],
  },
  {
    group: "Core", label: "Watchdog & Fixes", to: "/dashboard/watchdog", icon: Radio,
    badge: { text: "Live", tone: "new" },
    description: "Real-time pixel telemetry, margin shield, and action rollback receipts",
    keywords: ["watchdog", "telemetry", "pixel", "fixes", "rollback", "ledger"],
  },
  {
    group: "Operations", label: "Campaigns", to: "/dashboard/campaigns", icon: Mail,
    
    description: "Email and SMS marketing campaigns",
    keywords: ["mail", "email", "sms", "marketing", "automations", "workflows"],
  },
  {
    group: "Intelligence", label: "Customers", to: "/dashboard/customers", icon: Users,
    description: "Customer profiles and segments",
    keywords: ["users", "clients", "segments", "rfm", "contacts"],
  },
  {
    group: "Intelligence", label: "Analytics", to: "/dashboard/analytics", icon: BarChart3,
    description: "Deep dive into store performance",
    keywords: ["reports", "revenue", "stats", "metrics", "charts"],
  },
  {
    group: "Workspace", label: "Payout Reports", to: "/dashboard/payout-reports", icon: Receipt,
    badge: { text: "New", tone: "new" },
    description: "Monthly Shopify Payments payout reports for your accountant",
    keywords: ["payouts", "accountant", "bookkeeping", "pdf", "word", "excel", "docx", "xlsx", "bank", "shopify payments", "reconciliation", "statement"],
  },
  {
    group: "Workspace", label: "Integrations", to: "/dashboard/integrations", icon: Plug,
    description: "Connect Shopify, WooCommerce, and more",
    keywords: ["shopify", "woocommerce", "connect", "store", "apps", "plugins"],
  },
  {
    group: "Workspace", label: "Beta Features", to: "/dashboard/beta", icon: Layers,
    badge: { text: "Beta", tone: "beta" },
    description: "Early access to new Revluma features",
    keywords: ["experimental", "labs", "preview"],
  },
];

// MVP visibility only. Legacy pages and routes remain preserved.
const MVP_ROUTES = new Set([
  "/dashboard/overview",
  "/dashboard/brief",
  "/dashboard/performance",
  "/dashboard/net-profit",
  "/dashboard/rev-intell",
  "/dashboard/watchdog",
  "/dashboard/cart-recovery",
  "/dashboard/payout-reports",
  "/dashboard/integrations",
]);

const MVP_DESCRIPTIONS: Record<string, string> = {
  "/dashboard/overview": "Store health, priority findings, and next steps",
  "/dashboard/brief": "What happened today, and what it means",
  "/dashboard/performance": "Revenue, orders and what is driving the change",
  "/dashboard/net-profit": "True contribution margin, unitCost coverage, and SKU profitability",
  "/dashboard/rev-intell": "Investigate available store evidence with Rev",
  "/dashboard/watchdog": "Real-time storefront watchdog and verified 1-click fix receipts",
  "/dashboard/cart-recovery": "Live abandoned checkouts, recovery triggers, and checkout links",
  "/dashboard/payout-reports": "Monthly payout reports in PDF, Word and Excel",
  "/dashboard/integrations": "Manage Shopify connection and synchronization",
};

export const MVP_NAV: NavItem[] = NAV
  .filter((item) => MVP_ROUTES.has(item.to))
  .map((item) => ({
    ...item,
    group: "Workspace",
    description: MVP_DESCRIPTIONS[item.to] ?? item.description,
  }));
