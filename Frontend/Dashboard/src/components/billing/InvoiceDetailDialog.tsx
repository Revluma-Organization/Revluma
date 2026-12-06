import { useState, type FC, type ReactNode } from "react";
import { Check, Copy, Printer, RotateCcw } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PaymentBrandLogo } from "@/components/billing/PaymentBrandLogo";
import {
  describePayment, downloadInvoicePdf, formatBillingDate, formatExpiry, formatMoney, formatPeriod, type Invoice,
} from "@/lib/billing";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

interface InvoiceDetailDialogProps {
  invoice: Invoice | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called when the download failed. */
  onDownloadFailed?: () => void;
}

const Field: FC<{ label: string; children: ReactNode; className?: string }> = ({ label, children, className }) => (
  <div className={cn("min-w-0", className)}>
    <dt className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-muted">{label}</dt>
    <dd className="mt-1 text-[13.5px] leading-5 text-ink">{children}</dd>
  </div>
);

export function InvoiceStatusBadge({ status }: { status: Invoice["status"] }) {
  return status === "refunded" ? (
    <span className={ui.badgeNeutral}><RotateCcw className="h-3 w-3" aria-hidden="true" />Refunded</span>
  ) : (
    <span className={ui.badgeSuccess}><Check className="h-3 w-3" aria-hidden="true" />Paid</span>
  );
}

/**
 * The full invoice, as a document: who, when, what, how it was paid, and the
 * totals.
 *
 * Download fetches the server-rendered PDF rather than printing the dialog.
 * Printing went through `window.open`, which popup blockers kill, and produced a
 * screenshot of a web page rather than a document — no credit note, no stable
 * numbering, and a layout that changed with the viewport.
 */
export const InvoiceDetailDialog: FC<InvoiceDetailDialogProps> = ({ invoice, open, onOpenChange, onDownloadFailed }) => {
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  if (!invoice) return null;

  const download = async () => {
    setDownloading(true);
    try {
      await downloadInvoicePdf(invoice);
    } catch {
      onDownloadFailed?.();
    } finally {
      setDownloading(false);
    }
  };

  const money = (minor: number) => formatMoney(minor, invoice.currency);
  const card = invoice.payment.card;
  const expiry = card ? formatExpiry(card) : null;
  const period = formatPeriod(invoice.period_start, invoice.period_end);

  const copyReference = async () => {
    if (!invoice.payment.reference) return;
    try {
      await navigator.clipboard.writeText(invoice.payment.reference);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard can be blocked; the reference stays selectable.
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="invoice-detail"
        className={cn(ui.dialog, "flex max-h-[min(92vh,860px)] max-w-2xl flex-col overflow-hidden [&>button:last-child]:right-5 [&>button:last-child]:top-5 [&>button:last-child]:text-ink-muted")}
      >
        <div className="min-h-0 flex-1 overflow-y-auto">
          {/* Document header */}
          <div className="border-b border-line px-6 pb-6 pt-6 sm:px-8">
            <div className="flex items-center gap-2 pr-8">
              <span className="font-display text-[15px] font-bold tracking-[-0.02em] text-brand-deeper dark:text-brand-bright">Revluma</span>
              <span className="text-ink-faint" aria-hidden="true">/</span>
              <span className="text-[13px] font-medium text-ink-muted">Invoice</span>
            </div>
            <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
              <div className="min-w-0">
                <DialogTitle className="font-mono text-[15px] font-semibold tracking-normal text-ink">{invoice.number}</DialogTitle>
                <DialogDescription className="mt-1 text-[13px] text-ink-muted">
                  {invoice.plan_name} plan, billed {invoice.billing_cycle === "annual" ? "yearly" : "monthly"}
                </DialogDescription>
              </div>
              <div className="text-right">
                <p className="font-display text-[30px] font-semibold leading-none tracking-[-0.03em] text-ink tabular-nums">{money(invoice.total)}</p>
                <div className="mt-2 flex items-center justify-end gap-2">
                  <InvoiceStatusBadge status={invoice.status} />
                  {invoice.paid_at ? <span className="text-[12.5px] text-ink-muted">on {formatBillingDate(invoice.paid_at)}</span> : null}
                </div>
              </div>
            </div>
          </div>

          {/* Parties and facts */}
          <dl className="grid grid-cols-1 gap-x-8 gap-y-5 border-b border-line px-6 py-6 sm:grid-cols-2 sm:px-8">
            <Field label="Billed to">
              <span className="block font-medium">{invoice.bill_to.name ?? "Your workspace"}</span>
              {invoice.bill_to.email ? <span className="block truncate text-ink-muted">{invoice.bill_to.email}</span> : null}
            </Field>
            <Field label="From">
              <span className="block font-medium">Revluma</span>
              <span className="block text-ink-muted">Payments processed by Paystack</span>
            </Field>
            <Field label="Date issued">{formatBillingDate(invoice.issued_at) ?? "Not recorded"}</Field>
            <Field label="Billing period">{period ?? "Not recorded"}</Field>
            <Field label="Payment method">
              <span className="flex items-center gap-2.5">
                <PaymentBrandLogo brand={card?.last4 ? card.brand : invoice.payment.channel === "apple_pay" ? "applepay" : "card"} size="sm" />
                <span className="min-w-0">
                  <span className="block">{describePayment(card, invoice.payment.channel)}</span>
                  {expiry || card?.bank ? (
                    <span className="block text-[12.5px] text-ink-muted">{[expiry ? `Expires ${expiry}` : null, card?.bank].filter(Boolean).join(" · ")}</span>
                  ) : null}
                </span>
              </span>
            </Field>
            <Field label="Payment reference">
              {invoice.payment.reference ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-mono text-[12.5px] text-ink-soft">{invoice.payment.reference}</span>
                  <button type="button" onClick={copyReference} className={cn(ui.ghostButton, "h-7 w-7 px-0")} aria-label={copied ? "Reference copied" : "Copy payment reference"}>
                    {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  </button>
                </span>
              ) : "Not recorded"}
            </Field>
          </dl>

          {/* Line items */}
          <div className="px-6 py-6 sm:px-8">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[440px] text-left text-[13.5px]">
                <caption className="sr-only">Invoice line items</caption>
                <thead>
                  <tr className="border-b border-line text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                    <th scope="col" className="pb-2.5 font-semibold">Description</th>
                    <th scope="col" className="pb-2.5 text-right font-semibold">Qty</th>
                    <th scope="col" className="pb-2.5 text-right font-semibold">Unit price</th>
                    <th scope="col" className="pb-2.5 text-right font-semibold">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {invoice.line_items.map((item, index) => (
                    <tr key={index} className="border-b border-line-soft align-top">
                      <td className="py-3.5 pr-4">
                        <span className="block font-medium text-ink">{item.description}</span>
                        {period ? <span className="block text-[12.5px] text-ink-muted">{period}</span> : null}
                      </td>
                      <td className="py-3.5 text-right tabular-nums text-ink-soft">{item.quantity}</td>
                      <td className="py-3.5 text-right tabular-nums text-ink-soft">{money(item.unit_amount)}</td>
                      <td className="py-3.5 text-right font-medium tabular-nums text-ink">{money(item.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <dl className="ml-auto mt-4 w-full max-w-[280px] space-y-2 text-[13.5px] tabular-nums">
              <div className="flex justify-between"><dt className="text-ink-muted">Subtotal</dt><dd className="text-ink">{money(invoice.subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-muted">Tax</dt><dd className="text-ink">{money(invoice.tax)}</dd></div>
              <div className="flex justify-between border-t border-line pt-3 text-[15px] font-semibold"><dt className="text-ink">Total</dt><dd className="text-ink">{money(invoice.total)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-muted">Amount paid</dt><dd className="text-ink">{money(invoice.amount_paid)}</dd></div>
            </dl>
            <p className="mt-6 text-[12px] text-ink-muted">Amounts in {invoice.currency}.</p>
          </div>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-subtle px-6 py-4 sm:flex-row sm:items-center sm:justify-end sm:px-8">
          <button type="button" onClick={() => onOpenChange(false)} className={ui.secondaryButton}>Close</button>
          <button
            type="button"
            onClick={() => { void download(); }}
            disabled={downloading}
            className={ui.primaryButton}
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            {downloading ? "Preparing…" : "Download PDF"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
