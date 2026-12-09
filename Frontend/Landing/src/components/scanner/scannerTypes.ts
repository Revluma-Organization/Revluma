export type ScanPillarKey =
  | "checkout_cart"
  | "speed_scripts"
  | "links_traffic"
  | "catalog_margin"
  | "trust_ai";

export interface ScanPillarScores {
  checkout_cart: number;
  speed_scripts: number;
  links_traffic: number;
  catalog_margin: number;
  trust_ai: number;
}

export interface ScanCheck {
  id: string;
  pillar?: ScanPillarKey;
  category: string;
  status: "critical" | "warning" | "pass";
  title: string;
  detail: string;
  evidence_items: string[];
  proof_receipt?: Record<string, unknown> | null;
  fix_hint: string | null;
}

export interface ScanDiagnostics {
  cart_probe?: {
    status?: string;
    reason?: string;
    tested_variant_id?: number | null;
    product_handle?: string | null;
    add_status?: number | null;
    cart_verified?: boolean;
    cart_item_count?: number | null;
    checkout_handoff_status?: number | null;
    checkout_url_matched?: boolean;
    cleaned_up?: boolean;
    latency_ms?: number;
  } | null;
  ghost_scripts?: {
    external_hosts?: number;
    async_load_urls?: number;
    dead_script_endpoints?: number;
    vendors?: string[];
    ad_pixels?: string[];
  } | null;
  performance?: {
    ttfb_ms?: number;
    html_kb?: number;
    head_blocking_scripts?: number;
    head_stylesheets?: number;
    hero_lazy_loaded?: boolean;
    images_missing_dimensions?: number;
    psi_mobile?: {
      source?: string;
      performance_score?: number | null;
      lcp_ms?: number | null;
      cls?: number | null;
      inp_ms?: number | null;
      tbt_ms?: number | null;
    } | null;
  } | null;
  crawler?: {
    urls_sampled?: number;
    broken_count?: number;
  } | null;
  pdp_audit?: {
    url?: string;
    has_atc_form?: boolean;
    has_express_wallet?: boolean;
    dropdown_only_variants?: boolean;
    has_shipping_reassurance?: boolean;
    product_json_ld_valid?: boolean;
  } | null;
  ai_readability?: {
    llms_txt_status?: number | null;
    llms_txt_present?: boolean;
    llms_txt_customized?: boolean;
    has_organization_schema?: boolean;
    has_product_schema?: boolean;
    has_valid_product_schema?: boolean;
    has_canonical?: boolean;
    robots_blocks_storefront?: boolean;
  } | null;
}

export interface StoreScanReport {
  version?: number;
  scan_id: string;
  share_url?: string;
  is_sample: boolean;
  persisted?: boolean;
  scanned_at: string;
  duration_ms: number;
  store: {
    domain: string;
    myshopify_domain?: string | null;
    title: string;
    is_shopify: boolean;
    ttfb_ms: number;
    scanned_products: number;
    scanned_variants: number;
  };
  score: number;
  score_band: "healthy" | "needs_attention" | "at_risk";
  pillars?: ScanPillarScores;
  summary: { critical: number; warning: number; pass: number };
  diagnostics?: ScanDiagnostics;
  checks: ScanCheck[];
  limitations?: string[];
  compare_report?: StoreScanReport | null;
  compare_error?: string | null;
}

export const PILLAR_META: ReadonlyArray<{ key: ScanPillarKey; label: string; shortLabel: string }> = [
  { key: "checkout_cart", label: "Checkout & Cart Flow", shortLabel: "Cart & Checkout" },
  { key: "speed_scripts", label: "Speed & Ghost Scripts", shortLabel: "Speed & Scripts" },
  { key: "links_traffic", label: "Links & Ad Health", shortLabel: "Link Health" },
  { key: "catalog_margin", label: "Catalog & Pricing", shortLabel: "Catalog & Margin" },
  { key: "trust_ai", label: "Trust & AI Discovery", shortLabel: "Trust & AI" },
];

export function resolveApiBase(): string {
  const configured = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (typeof window !== "undefined") {
    const winBase = (window as unknown as { REVLUMA_API_BASE?: string }).REVLUMA_API_BASE;
    if (winBase) return winBase.replace(/\/$/, "");
    if (["localhost", "127.0.0.1"].includes(window.location.hostname)) {
      return "http://localhost:8000/api/v1";
    }
  }
  return "https://api.getrevluma.com/api/v1";
}

export function buildShareUrl(report: StoreScanReport): string {
  if (typeof window !== "undefined" && window.location.origin.includes("getrevluma.com")) {
    return `${window.location.origin}/scan/${report.scan_id}`;
  }
  return report.share_url || `https://getrevluma.com/scan/${report.scan_id}`;
}

export function resolveConnectShopDomain(report: StoreScanReport | null | undefined): string {
  if (!report || report.is_sample) return "";
  return String(report.store?.myshopify_domain || report.store?.domain || "")
    .trim()
    .toLowerCase();
}

export function buildConnectUrl(report: StoreScanReport | null | undefined, basePath: string): string {
  if (!report || report.is_sample) return basePath;
  const shop = resolveConnectShopDomain(report);
  const scanId = String(report.scan_id || "").trim();
  const params = new URLSearchParams();
  if (shop) params.set("shop", shop);
  if (scanId) params.set("scan_id", scanId);
  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

export function persistScanContext(report: StoreScanReport | null | undefined): void {
  if (typeof window === "undefined" || !report || report.is_sample) return;
  const shop = resolveConnectShopDomain(report);
  const scanId = String(report.scan_id || "").trim();
  try {
    if (shop) window.sessionStorage.setItem("revluma_scanned_shop", shop);
    if (scanId) window.sessionStorage.setItem("revluma_scan_id", scanId);
  } catch {
    // Ignore storage restrictions
  }
}

export function formatReceiptMarkdown(report: StoreScanReport): string {
  const shareUrl = buildShareUrl(report);
  const lines = [
    `# Revluma Storefront Leak Audit: ${report.store.domain}`,
    `- Hygiene Score: ${report.score}/100 (${report.summary.critical} critical, ${report.summary.warning} warnings, ${report.summary.pass} passed)`,
    `- Shareable Receipt: ${shareUrl}`,
    `- Audited At: ${report.scanned_at}`,
    "",
  ];
  if (report.pillars) {
    lines.push("## Pillar Breakdown");
    for (const p of PILLAR_META) {
      lines.push(`- ${p.label}: ${report.pillars[p.key]}/100`);
    }
    lines.push("");
  }
  lines.push("## Findings");
  for (const check of report.checks) {
    lines.push(`### [${check.status.toUpperCase()}] ${check.title}`);
    lines.push(check.detail);
    if (check.evidence_items.length > 0) {
      lines.push(`Evidence: ${check.evidence_items.join(" | ")}`);
    }
    lines.push("");
  }
  if (report.compare_report) {
    lines.push(
      `## Competitor Benchmark: ${report.compare_report.store.domain} (${report.compare_report.score}/100)`,
    );
  }
  return lines.join("\n");
}
