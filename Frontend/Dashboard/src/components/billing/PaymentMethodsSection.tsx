import { useCallback, useEffect, useRef, useState, type FC } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Loader2,
  LockKeyhole,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { BillingSection } from "@/components/billing/BillingSurface";
import { PaymentBrandLogo } from "@/components/billing/PaymentBrandLogo";
import { ApiError } from "@/lib/api";
import {
  brandLabel,
  channelLabel,
  completeCardUpdate,
  expiryStatus,
  fetchCardUpdateLink,
  formatBillingDate,
  formatExpiry,
  initializeCardUpdate,
  type CardOnFile,
} from "@/lib/billing";
import { openPaystackCheckout } from "@/lib/paystackInline";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Payment methods — one card, replaced right inside Revluma.
 *
 * Paystack holds the card; all Revluma stores is brand, last four digits, and
 * expiry. Replacing the card opens Paystack's Inline form here for a temporary
 * $1 verification charge (immediately refunded) to tokenize the new card and
 * move the recurring subscription without changing the renewal date.
 */

export interface PaymentMethodsSectionProps {
  card: CardOnFile | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onUpdated?: () => void | Promise<void>;
}

const Fact: FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-baseline justify-between gap-4 py-2.5 text-[13px] sm:grid sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:justify-start">
    <dt className="text-ink-muted">{label}</dt>
    <dd className="min-w-0 text-right text-ink sm:text-left">{children}</dd>
  </div>
);

/** A card face in the house band style: brand mark, masked number, expiry. */
const CardFace: FC<{ card: CardOnFile }> = ({ card }) => {
  const expiry = formatExpiry(card);
  return (
    <div
      aria-hidden="true"
      data-testid="card-face"
      className="relative aspect-[1.586] w-full max-w-[280px] shrink-0 overflow-hidden rounded-2xl bg-[linear-gradient(160deg,#6250F2_0%,#3B22DF_55%,#2B13CF_100%)] p-5 text-white shadow-[0_18px_40px_-18px_rgba(31,6,172,0.55)] ring-1 ring-inset ring-white/10"
    >
      <div className="pointer-events-none absolute -right-10 -top-16 h-40 w-40 rounded-full bg-white/10" />
      <div className="pointer-events-none absolute -bottom-20 -left-8 h-40 w-40 rounded-full bg-white/[0.06]" />
      <div className="relative flex h-full flex-col justify-between">
        <div className="flex items-start justify-between">
          <span className="h-7 w-9 rounded-md bg-gradient-to-br from-white/70 to-white/30 ring-1 ring-inset ring-white/40" />
          <PaymentBrandLogo brand={card.brand} size="md" className="border-white/30" />
        </div>
        <div>
          <p className="font-mono text-[16px] tracking-[0.18em] tabular-nums">•••• •••• •••• {card.last4 ?? "••••"}</p>
          <div className="mt-3 flex items-end justify-between text-[10.5px] uppercase tracking-[0.08em] text-white/70">
            <span className="truncate pr-3">{card.bank ?? brandLabel(card.brand)}</span>
            {expiry ? <span className="shrink-0"><span className="mr-1.5 text-white/55">Exp</span><span className="font-mono text-[12px] text-white">{expiry}</span></span> : null}
          </div>
        </div>
      </div>
    </div>
  );
};

export const PaymentMethodsSection: FC<PaymentMethodsSectionProps> = ({
  card,
  loading,
  failed,
  onRetry,
  onUpdated,
}) => {
  const [phase, setPhase] = useState<"idle" | "opening" | "modal_open" | "saving">("idle");
  const [feedback, setFeedback] = useState<{
    kind: "success" | "notice" | "error";
    message: string;
    fallbackUrl?: string | null;
  } | null>(null);
  const mountedRef = useRef(true);
  const handledQueryRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const finishCardUpdate = useCallback(
    async (reference: string, fallbackUrl: string | null = null) => {
      setPhase("saving");
      try {
        const result = await completeCardUpdate(reference);
        if (!mountedRef.current) return;
        await onUpdated?.();
        if (!mountedRef.current) return;

        const summary = result.card?.last4
          ? `${brandLabel(result.card.brand)} ending in ${result.card.last4}`
          : "your new card";
        const msg = `Card updated to ${summary}. The temporary $1 verification charge has been refunded.`;
        setFeedback({ kind: "success", message: msg });
        toast.success("Payment method updated.");
      } catch (err) {
        if (!mountedRef.current) return;
        const code = err instanceof ApiError ? (err.body as { code?: string } | null)?.code : undefined;
        const message =
          code === "CARD_NOT_REUSABLE"
            ? "That card can't be used for recurring billing. We refunded the temporary $1 verification charge — try a different card."
            : err instanceof Error
              ? err.message
              : "Could not complete card replacement. Please try again.";
        setFeedback({ kind: "error", message, fallbackUrl });
        toast.error(message);
      } finally {
        if (mountedRef.current) setPhase("idle");
      }
    },
    [onUpdated],
  );

  // If the merchant completed card replacement via the hosted redirect
  // fallback (?card_update=1&reference=...), finalize it automatically here.
  useEffect(() => {
    if (handledQueryRef.current || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("card_update") !== "1") return;
    const ref = params.get("reference") || params.get("trxref");
    if (!ref) return;
    handledQueryRef.current = true;
    params.delete("card_update");
    params.delete("reference");
    params.delete("trxref");
    const nextSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", cleanUrl);
    void finishCardUpdate(ref);
  }, [finishCardUpdate]);

  const fallbackToHosted = async (fallbackUrl: string | null): Promise<boolean> => {
    const url = fallbackUrl || (await fetchCardUpdateLink());
    if (url) {
      window.location.assign(url);
      return true;
    }
    return false;
  };

  const updateCard = async () => {
    setFeedback(null);
    setPhase("opening");
    let fallbackUrl: string | null = null;
    try {
      const init = await initializeCardUpdate();
      if (!mountedRef.current) return;
      fallbackUrl = init.authorization_url;

      if (!init.access_code || !init.public_key) {
        if (await fallbackToHosted(fallbackUrl)) return;
        setFeedback({
          kind: "error",
          message: "We couldn't open the secure card form. Email support@getrevluma.com and we'll replace the card for you.",
        });
        toast.error("We couldn't open the secure card form.");
        setPhase("idle");
        return;
      }

      setPhase("modal_open");
      await openPaystackCheckout({
        accessCode: init.access_code,
        publicKey: init.public_key,
        reference: init.reference,
        onLoad: () => {
          if (mountedRef.current) setPhase("modal_open");
        },
        onSuccess: (confirmedRef) => {
          if (!mountedRef.current) return;
          void finishCardUpdate(confirmedRef, fallbackUrl);
        },
        onCancel: () => {
          if (!mountedRef.current) return;
          setPhase("idle");
          setFeedback({
            kind: "notice",
            message: "Card replacement cancelled — your existing card is still on file.",
          });
        },
        onError: ({ loaded, message }) => {
          if (!mountedRef.current) return;
          if (!loaded && fallbackUrl) {
            window.location.assign(fallbackUrl);
            return;
          }
          setPhase("idle");
          setFeedback({
            kind: "error",
            message: message || "We couldn't verify that card. Try another card or use Paystack's hosted form.",
            fallbackUrl,
          });
        },
      });
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) {
        setPhase("idle");
        setFeedback({
          kind: "error",
          message: err.message || "There is no active recurring subscription to update yet.",
        });
        toast.error(err.message);
        return;
      }
      if (await fallbackToHosted(fallbackUrl)) return;
      setPhase("idle");
      const msg = "We couldn't open the secure card form. Email support@getrevluma.com and we'll replace the card for you.";
      setFeedback({ kind: "error", message: msg });
      toast.error(msg);
    }
  };

  const status = card ? expiryStatus(card) : null;
  const needsCard = !loading && (status === "expired" || status === "expiring");
  const busy = phase !== "idle";

  return (
    <BillingSection
      id="payment-method"
      title="Payment method"
      description="The card Paystack charges for your plan."
      testId="payment-method"
    >
      {loading ? (
        <div className="flex flex-col gap-6 p-5 sm:p-6 md:flex-row md:items-center" aria-busy="true" aria-label="Loading card">
          <span className="aspect-[1.586] w-full max-w-[280px] animate-pulse rounded-2xl bg-skeleton" />
          <span className="flex-1 space-y-2">
            <span className="block h-4 w-44 animate-pulse rounded bg-skeleton" />
            <span className="block h-3 w-32 animate-pulse rounded bg-skeleton" />
          </span>
        </div>
      ) : failed ? (
        <div role="alert" className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <p className="text-[13px] text-ink">We couldn&rsquo;t load your card on file.</p>
          <button type="button" onClick={onRetry} className={ui.secondaryButton}>Try again</button>
        </div>
      ) : !card ? (
        <div className="flex flex-col items-center px-6 py-10 text-center" data-testid="card-empty">
          <div className="flex h-[58px] w-[90px] items-center justify-center rounded-xl border border-dashed border-line-strong bg-subtle">
            <CreditCard className="h-5 w-5 text-ink-muted" aria-hidden="true" />
          </div>
          <h3 className="mt-4 text-[15px] font-semibold text-ink">No card on file yet</h3>
          <p className="mt-1 max-w-sm text-[13px] leading-5 text-ink-muted">
            Your card is saved securely by Paystack the first time you pay for a plan.
            Nothing is stored before that.
          </p>
          <a href="/dashboard/settings/subscription" className={cn(ui.primaryButton, "mt-5")}>
            Choose a plan
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-6 p-5 sm:p-6 md:flex-row md:items-center md:gap-8">
            <CardFace card={card} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[15px] font-semibold text-ink">
                  {brandLabel(card.brand)} ending in {card.last4 ?? "••••"}
                </p>
                <span className={ui.badgeBrand}><BadgeCheck className="h-3 w-3" aria-hidden="true" />Default</span>
                {status === "expired" ? <span className={ui.badgeWarning}><AlertTriangle className="h-3 w-3" aria-hidden="true" />Expired</span> : null}
                {status === "expiring" ? <span className={ui.badgeWarning}><AlertTriangle className="h-3 w-3" aria-hidden="true" />Expires soon</span> : null}
              </div>
              <dl className="mt-3 divide-y divide-line">
                <Fact label="Expires">{formatExpiry(card) ?? "Not provided"}</Fact>
                {card.bank ? <Fact label="Issued by">{card.bank}</Fact> : null}
                <Fact label="Type">{channelLabel(card.channel) ?? "Card"}</Fact>
                <Fact label="Last used">{formatBillingDate(card.last_used_at) ?? "Not recorded"}</Fact>
              </dl>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void updateCard()}
                  disabled={busy}
                  className={ui.secondaryButton}
                >
                  {busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {phase === "opening"
                    ? "Opening…"
                    : phase === "modal_open"
                      ? "Waiting for card…"
                      : phase === "saving"
                        ? "Saving card…"
                        : "Replace card"}
                </button>
                <span className="text-[12px] text-ink-muted">
                  Temporary $1 check, refunded immediately
                </span>
              </div>
            </div>
          </div>

          {feedback?.kind === "success" ? (
            <p
              role="status"
              data-testid="card-update-success"
              className="flex items-start gap-2 border-t border-success-line bg-success-soft px-5 py-3 text-[12.5px] leading-5 text-success sm:px-6"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{feedback.message}</span>
            </p>
          ) : null}

          {feedback?.kind === "notice" ? (
            <p
              role="status"
              className="border-t border-line bg-subtle px-5 py-3 text-[12.5px] leading-5 text-ink-muted sm:px-6"
            >
              {feedback.message}
            </p>
          ) : null}

          {feedback?.kind === "error" ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 border-t border-danger-line bg-danger-soft px-5 py-3 text-[12.5px] leading-5 text-danger sm:px-6"
            >
              <span>{feedback.message}</span>
              {feedback.fallbackUrl ? (
                <a
                  href={feedback.fallbackUrl}
                  className="inline-flex items-center gap-1 font-semibold underline underline-offset-4"
                >
                  Open Paystack page
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ) : null}
            </div>
          ) : null}

          {/* Only surfaced when it is actionable; a permanent warning is noise. */}
          {needsCard ? (
            <p role="status" className="flex items-start gap-2 border-t border-warning-line bg-warning-soft px-5 py-3 text-[12.5px] leading-5 text-warning sm:px-6">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              This card {status === "expired" ? "has expired" : "expires soon"}. Replace it before your next payment so your plan isn&rsquo;t interrupted.
            </p>
          ) : null}
        </>
      )}

      {/* The honest footnote. */}
      <div className="grid grid-cols-1 border-t border-line sm:grid-cols-2">
        <p className="flex items-start gap-2 px-5 py-3.5 text-[12px] leading-5 text-ink-muted sm:px-6">
          <LockKeyhole className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Revluma never sees or stores your card number. Paystack handles it, and we keep only the brand, last four digits and expiry so you know which card is charged.
        </p>
        <p className="flex items-start gap-2 border-t border-line px-5 py-3.5 text-[12px] leading-5 text-ink-muted sm:border-l sm:border-t-0 sm:px-6">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Replacing your card opens Paystack&rsquo;s secure form right here for a refundable $1 check. Your plan and renewal date stay exactly as they are.
        </p>
      </div>
    </BillingSection>
  );
};
