import { useMemo, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, Copy, Download, ExternalLink, Link2 } from "lucide-react";
import { SIGN_UP_URL } from "@/content";
import { buildConnectUrl, buildShareUrl, formatReceiptMarkdown, type ScanCheck, type StoreScanReport } from "./scannerTypes";

type Filter = "all" | ScanCheck["status"];

/** Findings shown before "Show all", so the landing page stays scannable. */
const PREVIEW_COUNT = 4;

const SEVERITY: Record<ScanCheck["status"], { word: string; rail: string; text: string; rank: number }> = {
  critical: { word: "Critical", rail: "bg-rose-500", text: "text-rose-700", rank: 0 },
  warning: { word: "Attention", rail: "bg-amber-500", text: "text-amber-700", rank: 1 },
  pass: { word: "Passed", rail: "bg-emerald-500", text: "text-emerald-700", rank: 2 },
};

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  async function copy(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 2400);
    } catch {
      setCopied(null);
    }
  }
  return { copied, copy };
}

/** Full-width findings under the scanner: filterable, worst first, with the share and connect actions. */
interface FindingsProps {
  report: StoreScanReport;
  /** How many findings to show before "Show more"; null shows all. */
  previewCount?: number | null;
  /** Show the raw proof receipt toggle on each finding. */
  showReceipts?: boolean;
  /** Offer a Markdown download next to the copy actions. */
  allowExport?: boolean;
  /** Link the leak card (hide on the card page itself). */
  linkCard?: boolean;
}

function downloadMarkdown(report: StoreScanReport) {
  const blob = new Blob([formatReceiptMarkdown(report)], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `revluma-scan-${report.store.domain}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function ReceiptToggle({ receipt }: { receipt: Record<string, unknown> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="scx-btn scx-btn--link -ml-1 text-[0.8rem]">
        <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
        {open ? "Hide machine receipt" : "Inspect machine receipt"}
      </button>
      {open && <pre className="scx-receipt">{JSON.stringify(receipt, null, 2)}</pre>}
    </div>
  );
}

export function ScanFindings({
  report,
  previewCount = PREVIEW_COUNT,
  showReceipts = false,
  allowExport = false,
  linkCard = true,
}: FindingsProps) {
  const [filter, setFilter] = useState<Filter>("all");
  const { copied, copy } = useCopy();

  const sorted = useMemo(
    () => [...report.checks].sort((a, b) => SEVERITY[a.status].rank - SEVERITY[b.status].rank),
    [report.checks],
  );
  const [expanded, setExpanded] = useState(false);
  const filtered = filter === "all" ? sorted : sorted.filter((c) => c.status === filter);
  const visible = expanded || previewCount === null ? filtered : filtered.slice(0, previewCount);
  const hidden = filtered.length - visible.length;

  const tabs: Array<{ key: Filter; label: string; count: number }> = [
    { key: "all", label: "All", count: report.checks.length },
    { key: "critical", label: "Critical", count: report.summary.critical },
    { key: "warning", label: "Attention", count: report.summary.warning },
    { key: "pass", label: "Passed", count: report.summary.pass },
  ];

  const sharePath = `/scan/${encodeURIComponent(report.scan_id)}`;
  const shareUrl = buildShareUrl(report);
  const connectUrl = buildConnectUrl(report, SIGN_UP_URL);

  return (
    <div className="scx-reveal mt-10 lg:mt-14">
      <div className="flex flex-col gap-4 border-b border-line pb-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h3 className="font-headline text-[1.45rem] font-bold tracking-[-0.02em] text-ink">
            What we found on <span className="[overflow-wrap:anywhere]">{report.store.domain}</span>
          </h3>
          <p className="mt-1 text-[0.88rem] text-ink-muted">
            Worst first. Each finding shows the evidence the scanner recorded.
          </p>
        </div>
        <div className="scx-tabs" role="group" aria-label="Filter findings">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={filter === t.key}
              onClick={() => setFilter(t.key)}
              className="scx-tab"
            >
              {t.label}
              <span className="tabular-nums text-ink-faint">{t.count}</span>
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="py-10 text-center text-[0.9rem] text-ink-muted">Nothing in this group.</p>
      ) : (
        <ul className="divide-y divide-line">
          {visible.map((check) => {
            const sev = SEVERITY[check.status];
            return (
              <li key={check.id} className="scx-finding">
                <span className={`scx-finding-rail ${sev.rail}`} aria-hidden="true" />
                <div className="grid gap-x-8 gap-y-2 md:grid-cols-[11rem_1fr]">
                  <div className="text-[0.78rem]">
                    <p className={`font-semibold ${sev.text}`}>{sev.word}</p>
                    <p className="mt-0.5 text-ink-muted">{check.category}</p>
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-headline text-[1rem] font-semibold leading-snug text-ink">{check.title}</h4>
                    <p className="mt-1 max-w-[68ch] text-[0.88rem] leading-relaxed text-ink-soft">{check.detail}</p>
                    {check.evidence_items.length > 0 && (
                      <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Evidence">
                        {check.evidence_items.map((item) => (
                          <li key={item}>
                            <code className="scx-evidence">{item}</code>
                          </li>
                        ))}
                      </ul>
                    )}
                    {check.fix_hint && check.status !== "pass" && (
                      <p className="mt-3 text-[0.84rem] text-ink-soft">
                        <span className="font-semibold text-indigo-brand">Next step: </span>
                        {check.fix_hint}
                      </p>
                    )}
                    {showReceipts && check.proof_receipt && <ReceiptToggle receipt={check.proof_receipt} />}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {hidden > 0 && (
        <div className="border-t border-line pt-4">
          <button type="button" onClick={() => setExpanded(true)} className="scx-btn scx-btn--ghost">
            Show {hidden} more {hidden === 1 ? "finding" : "findings"}
          </button>
        </div>
      )}

      {report.limitations && report.limitations.length > 0 && (
        <p className="mt-2 border-t border-line pt-4 text-[0.78rem] leading-relaxed text-ink-muted">
          {report.limitations.join(" ")}
        </p>
      )}

      <div className="scx-cta mt-8">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <p className="font-headline text-[1.15rem] font-semibold text-white [text-wrap:balance]">
              {report.is_sample
                ? "Run this on your own store, then match it to real orders."
                : `Connect ${report.store.domain} to see which of these leaks cost you orders.`}
            </p>
            <p className="mt-1 text-[0.84rem] text-white/65">7-day free trial, no card. Setup happens inside Shopify.</p>
          </div>
          <a href={connectUrl} className="scx-btn scx-btn--light shrink-0 self-start lg:self-auto">
            Connect Shopify app
            <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-white/10 pt-4">
          <span className="mr-2 min-w-0 truncate text-[0.8rem] text-white/55">
            Saved at <a href={sharePath} className="font-medium text-white/85 underline decoration-white/30 underline-offset-4 hover:text-white">{shareUrl.replace(/^https?:\/\//, "")}</a>
          </span>
          <button type="button" onClick={() => void copy("link", shareUrl)} className="scx-btn scx-btn--onDark">
            {copied === "link" ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
            {copied === "link" ? "Share URL copied" : "Copy share URL"}
          </button>
          <button
            type="button"
            onClick={() => void copy("receipt", formatReceiptMarkdown(report))}
            className="scx-btn scx-btn--onDark"
          >
            {copied === "receipt" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied === "receipt" ? "Receipt copied" : "Copy receipt"}
          </button>
          {allowExport && (
            <button type="button" onClick={() => downloadMarkdown(report)} className="scx-btn scx-btn--onDark">
              <Download size={14} aria-hidden="true" />
              Download .md
            </button>
          )}
          {linkCard && (
            <a href={sharePath} className="scx-btn scx-btn--onDark">
              Full store leak card
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
