import { useState } from "react";
import {
  Activity, AlertCircle, ArrowUpRight, Check, CheckCircle2, ChevronDown, ChevronRight,
  Copy, Globe, ShieldAlert, ShoppingCart, Sparkles, TriangleAlert, Zap,
} from "lucide-react";
import type { RevStorefrontReview, StorefrontCheckItem, StorefrontScanV2 } from "@/lib/revStream";

interface Props {
  storefrontReview?: RevStorefrontReview | null;
  dark?: boolean;
  compact?: boolean;
  onFollowUp?: (question: string) => void;
}

const PILLAR_LABELS: Array<{ key: keyof StorefrontScanV2["pillars"]; label: string }> = [
  { key: "checkout_cart", label: "Checkout & Cart" },
  { key: "speed_scripts", label: "Speed & Scripts" },
  { key: "links_traffic", label: "Links & Traffic" },
  { key: "catalog_margin", label: "Catalog & Margin" },
  { key: "trust_ai", label: "Trust & AI" },
];

const BAND_META: Record<string, { label: string; fg: string; bg: string; border: string }> = {
  healthy: { label: "Healthy", fg: "#067647", bg: "#ECFDF3", border: "#ABEFC6" },
  needs_attention: { label: "Needs attention", fg: "#B54708", bg: "#FFFAEB", border: "#FEDF89" },
  at_risk: { label: "At risk", fg: "#B42318", bg: "#FEF3F2", border: "#FECDCA" },
};

const CHECK_STATUS_STYLE: Record<string, { label: string; fg: string; bg: string }> = {
  critical: { label: "Critical", fg: "#B42318", bg: "#FEF3F2" },
  warning: { label: "Warning", fg: "#B54708", bg: "#FFFAEB" },
  pass: { label: "Pass", fg: "#067647", bg: "#ECFDF3" },
  skipped: { label: "Skipped", fg: "#475467", bg: "#F2F4F7" },
};

function pillarColor(score: number): string {
  if (score >= 85) return "#067647";
  if (score >= 65) return "#B54708";
  return "#B42318";
}

const ARTIFACT_LABELS: Record<string, string> = {
  llms_txt_draft: "Custom /llms.txt draft",
  redirects_csv: "Shopify 301 Redirects CSV",
  product_json_ld_snippet: "Liquid Product JSON-LD",
  theme_cleanup_patch: "Theme Script & LCP Checklist",
};

function formatProofReceipt(receipt: string | Record<string, unknown> | null | undefined): string | null {
  if (!receipt) return null;
  if (typeof receipt === "string") return receipt;
  if (typeof receipt === "object") {
    try {
      return Object.entries(receipt)
        .filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0))
        .slice(0, 4)
        .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
        .join(" · ");
    } catch {
      return null;
    }
  }
  return null;
}

function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^https:\/\/[^\s<>"']{1,300}$/i.test(trimmed) ? trimmed : null;
}

function CheckRow({
  check, dark, strong, muted, border, compact,
}: {
  check: StorefrontCheckItem; dark: boolean; strong: string; muted: string; border: string; compact: boolean;
}) {
  const [expanded, setExpanded] = useState(check.status === "critical");
  const badge = CHECK_STATUS_STYLE[check.status] ?? CHECK_STATUS_STYLE.warning;
  const evidence = Array.isArray(check.evidence_items) ? check.evidence_items.slice(0, 6) : [];
  const receiptText = formatProofReceipt(check.proof_receipt);
  const hasDetails = Boolean(check.detail || check.fix_hint || evidence.length > 0 || receiptText);

  return (
    <div
      style={{
        border: `1px solid ${border}`,
        borderRadius: 10,
        background: dark ? "rgba(255,255,255,0.02)" : "#FFFFFF",
        overflow: "hidden",
      }}
    >
      <button
        type="button"
        onClick={() => hasDetails && setExpanded((prev) => !prev)}
        aria-expanded={hasDetails ? expanded : undefined}
        className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left"
        style={{ cursor: hasDetails ? "pointer" : "default" }}
      >
        <span
          style={{
            marginTop: 2,
            fontSize: "0.62rem",
            fontWeight: 700,
            color: badge.fg,
            background: badge.bg,
            padding: "2px 6px",
            borderRadius: 999,
            whiteSpace: "nowrap",
            flexShrink: 0,
          }}
        >
          {badge.label}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span style={{ fontSize: "0.8125rem", fontWeight: 500, color: muted }}>
              {check.category}
            </span>
          </div>
          <p style={{ margin: "2px 0 0", fontSize: compact ? "0.78rem" : "0.82rem", fontWeight: 600, color: strong, lineHeight: 1.4 }}>
            {check.title}
          </p>
        </div>
        {hasDetails && (
          expanded
            ? <ChevronDown size={14} color={muted} className="mt-1 shrink-0" aria-hidden="true" />
            : <ChevronRight size={14} color={muted} className="mt-1 shrink-0" aria-hidden="true" />
        )}
      </button>

      {hasDetails && expanded && (
        <div
          style={{
            borderTop: `1px solid ${border}`,
            padding: "8px 12px 10px",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            background: dark ? "rgba(255,255,255,0.015)" : "#FCFCFD",
          }}
        >
          {check.detail && (
            <p style={{ margin: 0, fontSize: "0.74rem", color: muted, lineHeight: 1.55 }}>
              {check.detail}
            </p>
          )}
          {evidence.length > 0 && (
            <div className="flex flex-wrap gap-1.5" aria-label="Observed URLs or handles">
              {evidence.map((ev) => (
                <code
                  key={ev}
                  style={{
                    fontSize: "0.68rem",
                    color: strong,
                    background: dark ? "rgba(255,255,255,0.06)" : "#F2F4F7",
                    padding: "2px 6px",
                    borderRadius: 5,
                    wordBreak: "break-all",
                  }}
                >
                  {ev}
                </code>
              ))}
            </div>
          )}
          {receiptText && (
            <p style={{ margin: 0, fontSize: "0.7rem", color: muted }}>
              <strong style={{ color: strong }}>Proof:</strong> {receiptText}
            </p>
          )}
          {check.fix_hint && (
            <p style={{ margin: 0, fontSize: "0.72rem", color: dark ? "#D0D5DD" : "#344054", lineHeight: 1.5 }}>
              <strong style={{ color: dark ? "#66b5ff" : "#0169cc" }}>What to check:</strong> {check.fix_hint}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** "high" → "High": sentence case, never all caps (writing contract). */
function sentenceCase(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1).toLowerCase() : value;
}

export function RevStorefrontScanCard({
  storefrontReview, dark = false, compact = false, onFollowUp,
}: Props) {
  const [showPassed, setShowPassed] = useState(false);
  const [showRemediation, setShowRemediation] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [copiedArtifactKey, setCopiedArtifactKey] = useState<string | null>(null);

  const scan = storefrontReview?.scan_v2;
  if (!scan || typeof scan !== "object") return null;

  const strong = dark ? "#F2F4F7" : "#101828";
  const muted = dark ? "#98A2B3" : "#667085";
  const border = dark ? "rgba(255,255,255,0.09)" : "#EAECF0";
  const surface = dark ? "rgba(255,255,255,0.03)" : "#F9FAFB";

  const band = BAND_META[scan.score_band] ?? BAND_META.needs_attention;
  const compare = scan.compare_report && typeof scan.compare_report === "object" ? scan.compare_report : null;
  const scoreDelta = scan.score_delta && typeof scan.score_delta === "object" ? scan.score_delta : null;
  const telemetry = storefrontReview?.correlated_telemetry && typeof storefrontReview.correlated_telemetry === "object"
    ? storefrontReview.correlated_telemetry
    : null;
  const remediation = scan.remediation_plan && typeof scan.remediation_plan === "object" ? scan.remediation_plan : null;
  const remediationItems = Array.isArray(remediation?.items) ? remediation.items : [];
  const remediationArtifacts = remediation?.artifacts && typeof remediation.artifacts === "object"
    ? Object.entries(remediation.artifacts).filter(([, value]) => typeof value === "string" && value.length > 0)
    : [];
  const checks = Array.isArray(scan.checks) ? scan.checks : [];
  const flaggedChecks = checks.filter((c) => c.status === "critical" || c.status === "warning");
  const passedChecks = checks.filter((c) => c.status === "pass" || c.status === "skipped");

  const diag = scan.diagnostics ?? {};
  const cartProbe = diag.cart_probe;
  const ghostScripts = diag.ghost_scripts;
  const crawler = diag.crawler;
  const pdpAudit = diag.pdp_audit;
  const aiRead = diag.ai_readability;
  const shareUrl = scan.persisted ? safeHttpsUrl(scan.share_url) : null;

  const asyncLoadCount = ghostScripts?.async_load_count ?? ghostScripts?.async_load_urls ?? 0;
  const deadHostCount = ghostScripts?.dead_hosts ?? ghostScripts?.dead_script_endpoints ?? 0;
  const checkedRoutesCount = crawler?.checked_count ?? crawler?.urls_sampled ?? 0;

  const handleCopyArtifact = async (key: string, text: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedArtifactKey(key);
      setTimeout(() => setCopiedArtifactKey((curr) => (curr === key ? null : curr)), 2000);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  };

  const handleCopyShare = async () => {
    if (!shareUrl || typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 2000);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  };

  return (
    <section
      aria-label="Storefront diagnostic scorecard"
      style={{
        border: `1px solid ${border}`,
        borderRadius: 12,
        background: surface,
        padding: compact ? 12 : 16,
        display: "flex",
        flexDirection: "column",
        gap: compact ? 12 : 14,
      }}
    >
      {/* Top Score & Store Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div
            style={{
              width: compact ? 44 : 52,
              height: compact ? 44 : 52,
              borderRadius: 12,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              background: band.bg,
              border: `1px solid ${band.border}`,
              flexShrink: 0,
            }}
          >
            <span style={{ fontSize: compact ? "1rem" : "1.15rem", fontWeight: 800, color: band.fg, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>
              {scan.score}
            </span>
            <span style={{ fontSize: "0.58rem", fontWeight: 700, color: band.fg, opacity: 0.85 }}>/ 100</span>
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span style={{ fontSize: compact ? "0.86rem" : "0.94rem", fontWeight: 700, color: strong }} className="truncate">
                {scan.store?.domain || "Storefront diagnostic"}
              </span>
              <span
                style={{
                  fontSize: "0.64rem",
                  fontWeight: 700,
                  color: band.fg,
                  background: band.bg,
                  padding: "2px 7px",
                  borderRadius: 999,
                }}
              >
                {band.label}
              </span>
              {compare && (
                <span
                  style={{
                    fontSize: "0.66rem",
                    fontWeight: 650,
                    color: dark ? "#66b5ff" : "#0169cc",
                    background: dark ? "rgba(31,6,172,0.18)" : "rgba(31,6,172,0.08)",
                    padding: "2px 8px",
                    borderRadius: 999,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  vs {compare.store?.domain}: {compare.score}/100 ({scan.score - compare.score >= 0 ? "+" : ""}{scan.score - compare.score})
                </span>
              )}
              {scoreDelta && typeof scoreDelta.score_delta === "number" && (
                <span
                  style={{
                    fontSize: "0.64rem",
                    fontWeight: 700,
                    color: scoreDelta.score_delta >= 0 ? "#067647" : "#B42318",
                    background: scoreDelta.score_delta >= 0 ? "#ECFDF3" : "#FEF3F2",
                    padding: "2px 8px",
                    borderRadius: 999,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {scoreDelta.score_delta >= 0 ? `+${scoreDelta.score_delta}` : scoreDelta.score_delta} vs last scan
                </span>
              )}
            </div>
            <p style={{ margin: "3px 0 0", fontSize: "0.72rem", color: muted }}>
              {scan.summary?.critical ?? 0} critical · {scan.summary?.warning ?? 0} warnings · {scan.summary?.pass ?? 0} passed
              {typeof scan.store?.ttfb_ms === "number" ? ` · ${Math.round(scan.store.ttfb_ms)}ms TTFB` : ""}
            </p>
          </div>
        </div>

        {shareUrl && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleCopyShare}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium"
              style={{
                border: `1px solid ${border}`,
                background: dark ? "rgba(255,255,255,0.04)" : "#FFFFFF",
                color: strong,
                cursor: "pointer",
              }}
            >
              {copiedShare ? <Check size={12} color="#067647" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              {copiedShare ? "Copied link" : "Copy share link"}
            </button>
            <a
              href={shareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium"
              style={{
                border: `1px solid ${border}`,
                background: dark ? "rgba(255,255,255,0.04)" : "#FFFFFF",
                color: dark ? "#66b5ff" : "#0169cc",
                textDecoration: "none",
              }}
            >
              Open card
              <ArrowUpRight size={12} aria-hidden="true" />
            </a>
          </div>
        )}
      </div>

      {/* 5-Pillar Grid */}
      {scan.pillars && (
        <div
          className={compact ? "grid grid-cols-2 gap-2" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2"}
          aria-label="Storefront diagnostic pillars"
        >
          {PILLAR_LABELS.map(({ key, label }) => {
            const val = typeof scan.pillars?.[key] === "number" ? scan.pillars[key] : 100;
            const compareVal = typeof compare?.pillars?.[key] === "number" ? compare.pillars[key] : null;
            const barColor = pillarColor(val);
            return (
              <div
                key={key}
                style={{
                  border: `1px solid ${border}`,
                  borderRadius: 9,
                  padding: "8px 10px",
                  background: dark ? "rgba(255,255,255,0.02)" : "#FFFFFF",
                }}
              >
                <div className="flex items-center justify-between gap-1">
                  <span style={{ fontSize: "0.66rem", fontWeight: 600, color: muted }}>{label}</span>
                  {compareVal !== null && (
                    <span style={{ fontSize: "0.62rem", color: muted, fontVariantNumeric: "tabular-nums" }}>
                      {val - compareVal >= 0 ? `+${val - compareVal}` : val - compareVal}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: 4, fontSize: "0.88rem", fontWeight: 750, color: strong, fontVariantNumeric: "tabular-nums" }}>
                  {val}
                  <span style={{ fontSize: "0.68rem", fontWeight: 500, color: muted }}>/100</span>
                </div>
                <div style={{ marginTop: 5, height: 4, borderRadius: 999, background: dark ? "rgba(255,255,255,0.08)" : "#EAECF0", overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(4, Math.min(100, val))}%`, height: "100%", background: barColor, borderRadius: 999 }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Telemetry Highlights Strip */}
      <div className="flex flex-wrap gap-2" aria-label="Live technical telemetry">
        {cartProbe && (
          <span
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1"
            style={{
              fontSize: "0.7rem",
              color: strong,
              background: dark ? "rgba(255,255,255,0.04)" : "#FFFFFF",
              border: `1px solid ${border}`,
            }}
          >
            <ShoppingCart size={12} color={cartProbe.status === "verified" ? "#067647" : "#B54708"} aria-hidden="true" />
            Cart AJAX: <strong>{cartProbe.status === "verified" ? `OK (${cartProbe.add_status ?? 200})` : cartProbe.status}</strong>
          </span>
        )}
        {ghostScripts && (
          <span
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1"
            style={{
              fontSize: "0.7rem",
              color: strong,
              background: dark ? "rgba(255,255,255,0.04)" : "#FFFFFF",
              border: `1px solid ${border}`,
            }}
          >
            <Zap size={12} color={deadHostCount > 0 ? "#B42318" : muted} aria-hidden="true" />
            Scripts: <strong>{asyncLoadCount}</strong> legacy · <strong>{ghostScripts.external_hosts ?? 0}</strong> app hosts
          </span>
        )}
        {crawler && (
          <span
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1"
            style={{
              fontSize: "0.7rem",
              color: strong,
              background: dark ? "rgba(255,255,255,0.04)" : "#FFFFFF",
              border: `1px solid ${border}`,
            }}
          >
            <Globe size={12} color={(crawler.broken_count ?? 0) > 0 ? "#B42318" : "#067647"} aria-hidden="true" />
            Routes checked: <strong>{checkedRoutesCount}</strong> ({crawler.broken_count ?? 0} broken)
          </span>
        )}
        {aiRead && (
          <span
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1"
            style={{
              fontSize: "0.7rem",
              color: strong,
              background: dark ? "rgba(255,255,255,0.04)" : "#FFFFFF",
              border: `1px solid ${border}`,
            }}
          >
            <Sparkles size={12} color={aiRead.llms_txt_customized ? "#067647" : muted} aria-hidden="true" />
            /llms.txt: <strong>{aiRead.llms_txt_customized ? "Custom" : "Not set"}</strong>
            {pdpAudit ? ` · Wallets: ${pdpAudit.has_express_wallet ? "Detected" : "Unverified"}` : ""}
          </span>
        )}
      </div>

      {/* Connected Store Telemetry Context (when authenticated workspace telemetry exists) */}
      {telemetry && (
        <div
          aria-label="Connected store telemetry context"
          style={{
            border: `1px solid ${border}`,
            borderRadius: 10,
            padding: "9px 12px",
            background: dark ? "rgba(31,6,172,0.09)" : "#FFFFFF",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <span style={{ fontSize: "0.875rem", fontWeight: 600, color: muted }}>
            Connected store telemetry ({telemetry.period_label || "recent period"})
          </span>
          <p style={{ margin: 0, fontSize: "0.74rem", color: strong, lineHeight: 1.45, fontVariantNumeric: "tabular-nums" }}>
            {typeof telemetry.sessions === "number" ? `${telemetry.sessions.toLocaleString()} sessions` : "Telemetry active"}
            {typeof telemetry.add_to_cart_rate === "number" ? ` · ${(telemetry.add_to_cart_rate * 100).toFixed(2)}% add-to-cart` : ""}
            {typeof telemetry.checkout_completion_rate === "number" ? ` · ${(telemetry.checkout_completion_rate * 100).toFixed(2)}% checkout completion` : ""}
            {typeof telemetry.session_conversion_rate === "number" ? ` · ${(telemetry.session_conversion_rate * 100).toFixed(2)}% session conversion` : ""}
          </p>
          {Array.isArray(telemetry.devices) && telemetry.devices.length > 0 && (
            <p style={{ margin: 0, fontSize: "0.7rem", color: muted }}>
              Devices:{" "}
              {telemetry.devices
                .map((d) => `${d.device || "unknown"} ${typeof d.conversion_rate === "number" ? `${(d.conversion_rate * 100).toFixed(2)}%` : ""}`)
                .join(" · ")}
            </p>
          )}
        </div>
      )}

      {/* Priority Remediation Plan & Copy-Ready Fix Artifacts */}
      {(remediationItems.length > 0 || remediationArtifacts.length > 0) && (
        <div
          style={{
            border: `1px solid ${border}`,
            borderRadius: 10,
            background: dark ? "rgba(255,255,255,0.02)" : "#FFFFFF",
            overflow: "hidden",
          }}
        >
          <button
            type="button"
            onClick={() => setShowRemediation((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
            style={{ cursor: "pointer", background: "transparent", border: "none" }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles size={13} color={dark ? "#66b5ff" : "#0169cc"} aria-hidden="true" />
              <span style={{ fontSize: "0.74rem", fontWeight: 700, color: strong }}>
                Priority remediation blueprint
              </span>
              {remediationArtifacts.length > 0 && (
                <span
                  style={{
                    fontSize: "0.62rem",
                    fontWeight: 700,
                    color: dark ? "#66b5ff" : "#0169cc",
                    background: dark ? "rgba(31,6,172,0.18)" : "rgba(31,6,172,0.08)",
                    padding: "2px 6px",
                    borderRadius: 999,
                  }}
                >
                  {remediationArtifacts.length} copy-ready {remediationArtifacts.length === 1 ? "fix" : "fixes"}
                </span>
              )}
            </div>
            {showRemediation
              ? <ChevronDown size={14} color={muted} aria-hidden="true" />
              : <ChevronRight size={14} color={muted} aria-hidden="true" />}
          </button>

          {showRemediation && (
            <div
              style={{
                borderTop: `1px solid ${border}`,
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              {remediationItems.map((item, idx) => (
                <div key={`${item.check_id || idx}`} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      style={{
                        fontSize: "0.6rem",
                        fontWeight: 700,
                        color: item.priority === "high" ? "#B42318" : "#B54708",
                        background: item.priority === "high" ? "#FEF3F2" : "#FFFAEB",
                        padding: "1px 6px",
                        borderRadius: 999,
                      }}
                    >
                      #{item.rank ?? idx + 1} {sentenceCase(item.priority || "action")}
                    </span>
                    {item.surface && (
                      <span style={{ fontSize: "0.66rem", fontWeight: 600, color: muted }}>{item.surface}</span>
                    )}
                  </div>
                  <p style={{ margin: 0, fontSize: "0.74rem", fontWeight: 600, color: strong }}>{item.title}</p>
                  {item.fix && <p style={{ margin: 0, fontSize: "0.7rem", color: muted }}>{item.fix}</p>}
                </div>
              ))}

              {remediationArtifacts.map(([key, content]) => (
                <div
                  key={key}
                  style={{
                    border: `1px solid ${border}`,
                    borderRadius: 8,
                    overflow: "hidden",
                    background: dark ? "rgba(0,0,0,0.22)" : "#F9FAFB",
                  }}
                >
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1.5" style={{ borderBottom: `1px solid ${border}` }}>
                    <span style={{ fontSize: "0.68rem", fontWeight: 700, color: strong }}>
                      {ARTIFACT_LABELS[key] || key}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyArtifact(key, content)}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium"
                      style={{
                        border: `1px solid ${border}`,
                        background: dark ? "rgba(255,255,255,0.05)" : "#FFFFFF",
                        color: strong,
                        cursor: "pointer",
                      }}
                    >
                      {copiedArtifactKey === key ? <Check size={11} color="#067647" aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                      {copiedArtifactKey === key ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: "8px 10px",
                      fontSize: "0.66rem",
                      lineHeight: 1.45,
                      color: strong,
                      overflowX: "auto",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      maxHeight: 180,
                    }}
                  >
                    {content}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Flagged Check Rows */}
      {flaggedChecks.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-1.5">
            {scan.summary?.critical > 0
              ? <ShieldAlert size={13} color="#B42318" aria-hidden="true" />
              : <TriangleAlert size={13} color="#B54708" aria-hidden="true" />}
            <h4 style={{ margin: 0, fontSize: "0.9375rem", fontWeight: 600 }}>
              Diagnostic findings ({flaggedChecks.length})
            </h4>
          </div>
          {flaggedChecks.map((check) => (
            <CheckRow
              key={check.id}
              check={check}
              dark={dark}
              strong={strong}
              muted={muted}
              border={border}
              compact={compact}
            />
          ))}
        </div>
      )}

      {flaggedChecks.length === 0 && checks.length > 0 && (
        <div className="flex items-center gap-2 text-xs" style={{ color: "#067647" }}>
          <CheckCircle2 size={14} aria-hidden="true" />
          <span>All {passedChecks.length} automated technical storefront checks passed without blockers.</span>
        </div>
      )}

      {/* Passed / Skipped Accordion */}
      {passedChecks.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowPassed((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs font-medium"
            style={{ color: muted, cursor: "pointer", background: "transparent", border: "none", padding: 0 }}
          >
            {showPassed ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            {showPassed ? "Hide" : "Show"} {passedChecks.length} passed / skipped checks
          </button>
          {showPassed && (
            <div className="mt-2 flex flex-col gap-1.5">
              {passedChecks.map((check) => (
                <CheckRow
                  key={check.id}
                  check={check}
                  dark={dark}
                  strong={strong}
                  muted={muted}
                  border={border}
                  compact={compact}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Footer Note + Cross-Check Action */}
      <div className="flex flex-wrap items-center justify-between gap-2" style={{ borderTop: `1px solid ${border}`, paddingTop: 8 }}>
        <p className="inline-flex items-center gap-1.5" style={{ margin: 0, fontSize: "0.68rem", color: muted }}>
          <AlertCircle size={12} aria-hidden="true" />
          Public storefront observation only — does not reflect store sales or checkout conversion metrics.
        </p>
        {onFollowUp && (
          <button
            type="button"
            onClick={() => onFollowUp("Check my checkout completion and conversion metrics over the last 30 days")}
            className="inline-flex items-center gap-1 text-xs font-semibold"
            style={{ color: dark ? "#66b5ff" : "#0169cc", background: "transparent", border: "none", cursor: "pointer", padding: 0 }}
          >
            <Activity size={12} aria-hidden="true" />
            Check checkout data
          </button>
        )}
      </div>
    </section>
  );
}

export default RevStorefrontScanCard;
