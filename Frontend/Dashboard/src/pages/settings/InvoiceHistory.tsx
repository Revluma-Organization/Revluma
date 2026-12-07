import { useCallback, useEffect, useMemo, useState, type FC } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowDown, ChevronRight, FileSpreadsheet, Printer, ReceiptText, RefreshCw, RotateCcw, Search } from "lucide-react";
import { toast } from "sonner";
import { BillingPageHeader } from "@/components/billing/BillingPageHeader";
import { InvoiceDetailDialog } from "@/components/billing/InvoiceDetailDialog";
import { PaymentBrandLogo } from "@/components/billing/PaymentBrandLogo";
import {
  describePayment, downloadInvoicePdf, downloadTextFile, fetchInvoice, fetchInvoices, formatBillingDate, formatMoney, invoicesToCsv,
  type Invoice,
} from "@/lib/billing";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Invoices: every Shopify App Billing payment recorded for this workspace, newest
 * first. A row opens the full invoice (also reachable at ?invoice=<id>), the
 * print button produces the PDF, and Export writes a CSV of the list.
 */

type StatusFilter = "all" | "paid" | "refunded";
const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "paid", label: "Paid" },
  { id: "refunded", label: "Refunded" },
];

const rowShell = "rounded-[22px] border border-line bg-panel shadow-[0_2px_10px_-4px_rgba(16,24,40,0.06)]";

function InvoiceRow({ invoice, onOpen, onDownload }: { invoice: Invoice; onOpen: () => void; onDownload: () => void }) {
  const refunded = invoice.status === "refunded";
  const card = invoice.payment.card;
  return (
    <li className={cn(rowShell, "group relative flex items-center gap-3 p-3.5 transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-[0_10px_24px_-14px_rgba(16,24,40,0.22)] sm:gap-4 sm:p-4")} data-testid="invoice-row">
      <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-full", refunded ? "bg-wash text-ink-muted" : "bg-success-soft text-success")} aria-hidden="true">
        {refunded ? <RotateCcw className="h-[18px] w-[18px]" /> : <ArrowDown className="h-[18px] w-[18px]" />}
      </span>

      <div className="min-w-0 flex-1">
        {/* The whole row opens the invoice; the button covers it (stretched link pattern). */}
        <button
          type="button"
          onClick={onOpen}
          className={cn(ui.focusRing, "block max-w-full cursor-pointer truncate rounded text-left text-[14.5px] font-semibold text-ink after:absolute after:inset-0 after:rounded-[22px] after:content-['']")}
          aria-label={`Open invoice ${invoice.number}, ${formatMoney(invoice.total, invoice.currency)}, ${refunded ? "refunded" : "paid"}`}
        >
          {invoice.number}
        </button>
        <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-muted">
          <PaymentBrandLogo brand={card?.last4 ? card.brand : "card"} size="sm" className="h-4 w-6 rounded-[3px]" />
          <span className="truncate">{describePayment(card, invoice.payment.channel)}</span>
          <span className="hidden text-ink-faint sm:inline" aria-hidden="true">·</span>
          <span className="hidden truncate sm:inline">{invoice.plan_name} {invoice.billing_cycle === "annual" ? "yearly" : "monthly"}</span>
        </p>
      </div>

      <div className="shrink-0 text-right">
        <p className={cn("text-[14.5px] font-bold tabular-nums", refunded ? "text-ink-muted line-through decoration-1" : "text-success")}>
          {formatMoney(invoice.total, invoice.currency)}
        </p>
        <p className="mt-1 text-[12.5px] font-medium tabular-nums text-ink-muted">{formatBillingDate(invoice.issued_at) ?? ""}</p>
      </div>

      <div className="relative z-10 flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onDownload}
          className={cn(ui.focusRing, "flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-wash text-ink-muted transition-colors hover:bg-brand-soft hover:text-brand-strong")}
          aria-label={`Download invoice ${invoice.number} as PDF`}
          title="Download PDF"
        >
          <Printer className="h-4 w-4" aria-hidden="true" />
        </button>
        <ChevronRight className="hidden h-4 w-4 text-ink-faint transition-transform duration-200 group-hover:translate-x-0.5 sm:block" aria-hidden="true" />
      </div>
    </li>
  );
}

function RowSkeleton() {
  return (
    <li className={cn(rowShell, "flex items-center gap-4 p-4")} aria-hidden="true">
      <span className="h-11 w-11 animate-pulse rounded-full bg-skeleton" />
      <span className="flex-1 space-y-2"><span className="block h-3.5 w-36 animate-pulse rounded bg-skeleton" /><span className="block h-3 w-48 animate-pulse rounded bg-skeleton" /></span>
      <span className="space-y-2"><span className="ml-auto block h-3.5 w-16 animate-pulse rounded bg-skeleton" /><span className="block h-3 w-20 animate-pulse rounded bg-skeleton" /></span>
    </li>
  );
}

export const InvoiceHistory: FC = () => {
  const { pathname } = useLocation();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const [deepLinked, setDeepLinked] = useState<Invoice | null>(null);
  const selectedId = searchParams.get("invoice");

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setInvoices(await fetchInvoices());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const selected = useMemo(
    () => (selectedId ? invoices.find((invoice) => invoice.id === selectedId) ?? (deepLinked?.id === selectedId ? deepLinked : null) : null),
    [deepLinked, invoices, selectedId],
  );

  // A shared ?invoice= link for an invoice outside the loaded list: fetch it alone.
  useEffect(() => {
    if (!selectedId || loading || selected) return;
    let cancelled = false;
    fetchInvoice(selectedId)
      .then((invoice) => { if (!cancelled && invoice) setDeepLinked(invoice); })
      .catch(() => { if (!cancelled) toast.error("That invoice isn't available."); });
    return () => { cancelled = true; };
  }, [loading, selected, selectedId]);

  const openInvoice = (id: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set("invoice", id); else next.delete("invoice");
    setSearchParams(next, { replace: true });
  };

  const download = (invoice: Invoice) => {
    downloadInvoicePdf(invoice).catch(() => toast.error("Could not download the invoice. Try again in a moment."));
  };

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return invoices.filter((invoice) => {
      if (filter !== "all" && invoice.status !== filter) return false;
      if (!needle) return true;
      return [invoice.number, invoice.plan_name, formatBillingDate(invoice.issued_at) ?? "", formatMoney(invoice.total, invoice.currency), describePayment(invoice.payment.card, invoice.payment.channel)]
        .some((value) => value.toLowerCase().includes(needle));
    });
  }, [filter, invoices, query]);

  const exportCsv = () => {
    downloadTextFile(`revluma-invoices-${new Date().toISOString().slice(0, 10)}.csv`, invoicesToCsv(visible));
    toast.success(`Exported ${visible.length} ${visible.length === 1 ? "invoice" : "invoices"}.`);
  };

  return (
    <div className="space-y-6">
      <BillingPageHeader
        title="Invoices"
        description="Every payment for this workspace. Open one to see the full invoice."
        actions={
          <button type="button" onClick={exportCsv} disabled={loading || visible.length === 0} className={cn(ui.secondaryButton, "rounded-full px-4")}>
            <FileSpreadsheet className="h-4 w-4 text-brand-strong dark:text-brand-bright" aria-hidden="true" />Export CSV
          </button>
        }
      />

      {invoices.length > 0 ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div role="radiogroup" aria-label="Filter invoices by status" className="flex items-center gap-2 overflow-x-auto">
            {FILTERS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={filter === id}
                onClick={() => setFilter(id)}
                className={cn(
                  ui.focusRing,
                  "h-9 shrink-0 cursor-pointer rounded-full px-4 text-[13px] font-semibold transition-colors duration-200",
                  filter === id ? "bg-ink text-panel" : "border border-line bg-panel text-ink-soft hover:bg-wash hover:text-ink",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="relative block w-full sm:w-64">
            <span className="sr-only">Search invoices</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search invoices" className={cn(ui.input, "rounded-full pl-9")} />
          </label>
        </div>
      ) : null}

      {loading ? (
        <ul className="space-y-3" aria-busy="true" aria-label="Loading invoices">{[0, 1, 2].map((key) => <RowSkeleton key={key} />)}</ul>
      ) : error ? (
        <div role="alert" className={cn(rowShell, "flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between")}>
          <p className="flex items-center gap-2 text-[13.5px] text-ink"><AlertCircle className="h-4 w-4 text-danger" aria-hidden="true" />We couldn't load your invoices.</p>
          <button type="button" onClick={() => void load()} className={ui.secondaryButton}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Try again</button>
        </div>
      ) : invoices.length === 0 ? (
        <div className="flex flex-col items-center rounded-[22px] border border-dashed border-line-strong bg-panel/60 px-6 py-14 text-center" data-testid="invoices-empty">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-brand-soft text-brand-strong ring-1 ring-inset ring-brand-line dark:text-brand-bright">
            <ReceiptText className="h-5 w-5" aria-hidden="true" />
          </span>
          <h2 className="mt-4 text-[15px] font-semibold text-ink">No invoices yet</h2>
          <p className="mt-1 max-w-sm text-[13px] leading-5 text-ink-muted">Your first invoice appears here as soon as you pay for a plan. Free trials don't create invoices.</p>
        </div>
      ) : visible.length === 0 ? (
        <div className={cn(rowShell, "px-6 py-10 text-center")}>
          <p className="text-[14px] font-semibold text-ink">No matching invoices</p>
          <button type="button" onClick={() => { setFilter("all"); setQuery(""); }} className={cn(ui.textLink, "mt-2")}>Clear filters</button>
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Invoices">
          {visible.map((invoice) => (
            <InvoiceRow key={invoice.id} invoice={invoice} onOpen={() => openInvoice(invoice.id)} onDownload={() => download(invoice)} />
          ))}
        </ul>
      )}

      <InvoiceDetailDialog
        invoice={selected}
        open={Boolean(selected)}
        onOpenChange={(open) => { if (!open) openInvoice(null); }}
        onDownloadFailed={() => toast.error("Could not download the invoice. Try again in a moment.")}
      />
    </div>
  );
};

export default InvoiceHistory;
