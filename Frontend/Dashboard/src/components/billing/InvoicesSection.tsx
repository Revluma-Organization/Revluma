import { useMemo, useState, type FC } from "react";
import { ChevronRight, Download, ReceiptText } from "lucide-react";
import { toast } from "sonner";
import { BillingSection } from "@/components/billing/BillingSurface";
import { PaymentBrandLogo } from "@/components/billing/PaymentBrandLogo";
import {
  describePayment, downloadInvoicePdf, formatBillingDate, formatMoney,
  type Invoice as InvoiceRecord,
} from "@/lib/billing";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Transaction history.
 *
 * ChatGPT's version is a plain reverse-chronological list with a *View* action
 * per row and *View all* at the bottom. That is the right shape, and the reason
 * it is right is that an invoice list has exactly one primary question ("what
 * did I pay, and when?") and every row should answer it without a click.
 *
 * What we add, because the data supports it and merchants ask for it: a CSV
 * export, and a download that grabs the document directly instead of opening a
 * dialog first. What we do not add: invented invoices, or a "pending" state
 * that does not exist in the API.
 */

export interface InvoicesSectionProps {
  invoices: InvoiceRecord[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onOpen: (invoice: InvoiceRecord) => void;
  /** Show everything vs. the newest few. Omit to disable truncation. */
  initialCount?: number;
  showViewAllHref?: string;
}

function StatusPill({ status }: { status: string }) {
  const refunded = status === "refunded";
  return (
    <span className={refunded ? ui.badgeNeutral : ui.badgeSuccess}>
      {refunded ? "Refunded" : "Paid"}
    </span>
  );
}

function Row({ invoice, onOpen }: { invoice: InvoiceRecord; onOpen: () => void }) {
  const refunded = invoice.status === "refunded";
  const card = invoice.payment.card;
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    setDownloading(true);
    try {
      await downloadInvoicePdf(invoice);
      toast.success(`Invoice ${invoice.number} downloaded.`);
    } catch {
      toast.error("Could not download the invoice. Try again in a moment.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <li className="group relative flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-wash sm:px-6" data-testid="invoice-row">
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            ui.focusRing,
            "block max-w-full cursor-pointer truncate rounded text-left text-[13.5px] font-semibold text-ink",
            // Stretched-link: the whole row is the hit area, the button is the label.
            "after:absolute after:inset-0 after:content-['']",
          )}
          aria-label={`Open invoice ${invoice.number}, ${formatMoney(invoice.total, invoice.currency)}, ${refunded ? "refunded" : "paid"}`}
        >
          {invoice.number}
        </button>
        <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-muted">
          <PaymentBrandLogo brand={card?.last4 ? card.brand : "card"} size="sm" className="h-4 w-6 rounded-[3px]" />
          <span className="truncate">{describePayment(card, invoice.payment.channel)}</span>
          <span className="hidden text-ink-faint sm:inline" aria-hidden="true">·</span>
          <span className="hidden truncate sm:inline">{formatBillingDate(invoice.issued_at) ?? ""}</span>
        </p>
      </div>

      <div className="hidden shrink-0 sm:block">
        <StatusPill status={invoice.status} />
      </div>

      <div className="shrink-0 text-right">
        <p className={cn("text-[13.5px] font-semibold tabular-nums", refunded ? "text-ink-muted line-through decoration-1" : "text-ink")}>
          {formatMoney(invoice.total, invoice.currency)}
        </p>
        <p className="mt-0.5 text-[12px] tabular-nums text-ink-muted sm:hidden">
          {formatBillingDate(invoice.issued_at) ?? ""}
        </p>
      </div>

      <div className="relative z-10 flex shrink-0 items-center">
        <button
          type="button"
          onClick={() => void download()}
          disabled={downloading}
          className={cn(ui.focusRing, "flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-wash hover:text-ink disabled:opacity-50")}
          aria-label={`Download invoice ${invoice.number} as PDF`}
          title="Download PDF"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
        </button>
        <ChevronRight className="hidden h-4 w-4 text-ink-faint transition-transform group-hover:translate-x-0.5 sm:block" aria-hidden="true" />
      </div>
    </li>
  );
}

export const InvoicesSection: FC<InvoicesSectionProps> = ({
  invoices, loading, failed, onRetry, onOpen, initialCount, showViewAllHref,
}) => {
  const [expanded, setExpanded] = useState(false);
  const visible = useMemo(
    () => (initialCount && !expanded ? invoices.slice(0, initialCount) : invoices),
    [invoices, initialCount, expanded],
  );
  const hidden = invoices.length - visible.length;

  return (
    <BillingSection
      id="invoices"
      title="Invoices"
      description="Every payment made on this workspace, newest first."
      testId="invoices-section"
      action={
        invoices.length > 0 ? (
          <a href="/dashboard/settings/invoices" className={ui.textLink}>View all</a>
        ) : null
      }
    >
      {loading ? (
        <ul className="divide-y divide-line" aria-busy="true" aria-label="Loading invoices">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex items-center gap-3 px-5 py-4 sm:px-6" aria-hidden="true">
              <span className="flex-1 space-y-2">
                <span className="block h-3.5 w-32 animate-pulse rounded bg-skeleton" />
                <span className="block h-3 w-48 animate-pulse rounded bg-skeleton" />
              </span>
              <span className="h-3.5 w-16 animate-pulse rounded bg-skeleton" />
            </li>
          ))}
        </ul>
      ) : failed ? (
        <div role="alert" className="flex flex-col gap-3 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="text-[13px] text-ink">We couldn&rsquo;t load your invoices.</p>
          <button type="button" onClick={onRetry} className={ui.secondaryButton}>Try again</button>
        </div>
      ) : invoices.length === 0 ? (
        <div className="flex flex-col items-center px-6 py-10 text-center" data-testid="invoices-empty">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-wash">
            <ReceiptText className="h-5 w-5 text-ink-muted" aria-hidden="true" />
          </div>
          <h3 className="mt-3 text-[14px] font-semibold text-ink">No invoices yet</h3>
          <p className="mt-1 max-w-xs text-[13px] leading-5 text-ink-muted">
            Your first invoice appears here within a minute of a successful payment, and you can download it as a PDF.
          </p>
        </div>
      ) : (
        <>
          <ul className="divide-y divide-line">
            {visible.map((invoice) => (
              <Row key={invoice.id} invoice={invoice} onOpen={() => onOpen(invoice)} />
            ))}
          </ul>
          {hidden > 0 ? (
            <div className="border-t border-line px-5 py-3 sm:px-6">
              <button type="button" onClick={() => setExpanded(true)} className={ui.textLink}>
                Show {hidden} older {hidden === 1 ? "invoice" : "invoices"}
              </button>
            </div>
          ) : null}
          {showViewAllHref && expanded ? (
            <div className="border-t border-line px-5 py-3 sm:px-6">
              <a href={showViewAllHref} className={ui.textLink}>Open the full invoice history</a>
            </div>
          ) : null}
        </>
      )}
    </BillingSection>
  );
};
