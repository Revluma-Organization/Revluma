import { useCallback, useEffect, useRef, useState, type FC } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { PaymentBrandLogo, type PaymentBrand } from "@/components/billing/PaymentBrandLogo";
import {
  initializeCheckout,
  verifyCheckoutPayment,
  type CheckoutInitializeResult,
} from "@/lib/billing";
import { openPaystackCheckout } from "@/lib/paystackInline";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/authStore";

// Card details are never collected here. Paystack's Inline form opens right
// inside this page for a server-initialized USD access_code (or redirects to
// Paystack's hosted URL as a fallback when no public key is configured).
export const CHECKOUT_PLANS = {
  starter: { name: "Starter", monthly: 19, annualPerMonth: 15 },
  premium: { name: "Premium", monthly: 29, annualPerMonth: 23 },
} as const;

type PlanId = keyof typeof CHECKOUT_PLANS;
type Cycle = "monthly" | "annual";

const LEGACY_PLANS: Record<string, PlanId> = { growth: "starter", scale: "premium" };

export function resolveCheckoutSelection(rawPlan: string | null | undefined, rawCycle: string | null | undefined) {
  const key = String(rawPlan || "starter").trim().toLowerCase();
  const plan: PlanId = key in CHECKOUT_PLANS ? (key as PlanId) : LEGACY_PLANS[key] || "starter";
  const cycle: Cycle = rawCycle === "annual" || rawCycle === "yearly" ? "annual" : "monthly";
  const config = CHECKOUT_PLANS[plan];
  const total = cycle === "annual" ? config.annualPerMonth * 12 : config.monthly;
  return {
    plan,
    cycle,
    name: config.name,
    perMonth: cycle === "annual" ? config.annualPerMonth : config.monthly,
    total,
  };
}

const usd = (amount: number) => `$${amount.toLocaleString("en-US")}`;

const ACCEPTED_CHECKOUT_BRANDS: PaymentBrand[] = [
  "visa",
  "mastercard",
  "verve",
  "amex",
  "applepay",
  "googlepay",
];

type CheckoutStage =
  | { kind: "idle"; notice?: string }
  | { kind: "opening" }
  | { kind: "modal_open" }
  | { kind: "verifying"; reference: string }
  | { kind: "bank_transfer_pending"; reference: string; message: string; checks: number }
  | { kind: "succeeded"; plan: string; billingCycle: string; recurring: boolean }
  | { kind: "error"; message: string; fallbackUrl: string | null };

const MAX_TRANSFER_POLLS = 30;
const TRANSFER_POLL_MS = 4000;

export const Checkout: FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((state) => state.user);
  const checkSession = useAuthStore((state) => state.checkSession);

  const query = new URLSearchParams(location.search);
  const state = (location.state || {}) as { plan?: string; cycle?: string };
  const selection = resolveCheckoutSelection(
    state.plan || query.get("plan"),
    state.cycle || query.get("interval"),
  );

  const [stage, setStage] = useState<CheckoutStage>({ kind: "idle" });
  const mountedRef = useRef(true);
  const pollTimerRef = useRef<number | null>(null);
  const initCacheRef = useRef<{ key: string; data: CheckoutInitializeResult } | null>(null);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPollTimer();
    };
  }, [clearPollTimer]);

  const verifyReference = useCallback(
    async (reference: string, fallbackUrl: string | null, pollCount = 0) => {
      clearPollTimer();
      try {
        const verified = await verifyCheckoutPayment(reference);
        if (!mountedRef.current) return;

        if (verified.pending) {
          const nextChecks = pollCount + 1;
          setStage({
            kind: "bank_transfer_pending",
            reference,
            message: verified.message,
            checks: nextChecks,
          });
          if (nextChecks < MAX_TRANSFER_POLLS) {
            pollTimerRef.current = window.setTimeout(() => {
              void verifyReference(reference, fallbackUrl, nextChecks);
            }, TRANSFER_POLL_MS);
          }
          return;
        }

        // Refresh user/subscription store so navigating to the dashboard shows
        // the newly activated plan without requiring a full page reload.
        await checkSession().catch(() => {});
        if (!mountedRef.current) return;

        setStage({
          kind: "succeeded",
          plan: verified.plan,
          billingCycle: verified.billing_cycle,
          recurring: verified.recurring,
        });
      } catch (err) {
        if (!mountedRef.current) return;
        setStage({
          kind: "error",
          message:
            err instanceof Error
              ? err.message
              : "Could not confirm your payment yet. If you were charged, email support@getrevluma.com.",
          fallbackUrl,
        });
      }
    },
    [checkSession, clearPollTimer],
  );

  const handlePay = async () => {
    clearPollTimer();
    setStage({ kind: "opening" });
    let fallbackUrl: string | null = null;
    const selectionKey = `${selection.plan}:${selection.cycle}`;
    try {
      const cached =
        initCacheRef.current?.key === selectionKey ? initCacheRef.current.data : null;
      const init = cached ?? (await initializeCheckout(selection.plan, selection.cycle));
      if (!mountedRef.current) return;
      if (init.access_code && init.public_key) {
        initCacheRef.current = { key: selectionKey, data: init };
      }
      fallbackUrl = init.authorization_url;

      if (!init.access_code || !init.public_key) {
        if (init.authorization_url) {
          window.location.href = init.authorization_url;
          return;
        }
        setStage({
          kind: "error",
          message: "Could not start checkout. Please try again.",
          fallbackUrl: null,
        });
        return;
      }

      setStage({ kind: "modal_open" });
      await openPaystackCheckout({
        accessCode: init.access_code,
        publicKey: init.public_key,
        reference: init.reference,
        onLoad: () => {
          if (mountedRef.current) setStage({ kind: "modal_open" });
        },
        onSuccess: (confirmedRef) => {
          initCacheRef.current = null;
          if (!mountedRef.current) return;
          setStage({ kind: "verifying", reference: confirmedRef });
          void verifyReference(confirmedRef, fallbackUrl, 0);
        },
        onBankTransferConfirmationPending: (pendingRef) => {
          initCacheRef.current = null;
          if (!mountedRef.current) return;
          setStage({
            kind: "bank_transfer_pending",
            reference: pendingRef,
            message:
              "Waiting for your bank transfer to clear. We will activate your plan automatically once Paystack confirms it.",
            checks: 0,
          });
          pollTimerRef.current = window.setTimeout(() => {
            void verifyReference(pendingRef, fallbackUrl, 0);
          }, TRANSFER_POLL_MS);
        },
        onCancel: () => {
          if (!mountedRef.current) return;
          setStage({
            kind: "idle",
            notice: "Payment cancelled — you weren't charged. You can try again whenever you're ready.",
          });
        },
        onError: ({ loaded, message }) => {
          if (loaded) initCacheRef.current = null;
          if (!mountedRef.current) return;
          if (!loaded && fallbackUrl) {
            window.location.href = fallbackUrl;
            return;
          }
          setStage({
            kind: "error",
            message: message || "Could not complete payment. Please try again.",
            fallbackUrl,
          });
        },
      });
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setStage({
        kind: "error",
        message:
          err instanceof Error
            ? err.message
            : "Network error. Check your connection and try again.",
        fallbackUrl,
      });
    }
  };

  const busy =
    stage.kind === "opening" ||
    stage.kind === "modal_open" ||
    stage.kind === "verifying";

  return (
    <div className="h-full w-full overflow-y-auto bg-workspace px-4 py-10 text-ink sm:px-6 lg:px-8">
      <div className="mx-auto max-w-xl pb-12">
        <div className="mb-8 flex items-center justify-between">
          <button
            type="button"
            onClick={() => navigate(-1)}
            disabled={stage.kind === "verifying"}
            className={cn(ui.ghostButton, "-ml-2 px-2")}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back</span>
          </button>
          <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-success">
            <Lock className="h-4 w-4" aria-hidden="true" />
            <span>Secure checkout</span>
          </div>
        </div>

        <h1 className="text-[1.625rem] font-semibold leading-tight tracking-[-0.025em] text-ink">
          Review and pay
        </h1>
        <p className="mt-1 text-[13.5px] leading-5 text-ink-muted">
          Paystack&apos;s secure payment form opens right here — you won&apos;t leave Revluma, and Revluma never sees your card details.
        </p>

        {stage.kind === "succeeded" ? (
          <section
            aria-label="Payment confirmed"
            data-testid="checkout-success"
            className="mt-6 rounded-2xl border border-success-line bg-panel p-6 shadow-sm"
          >
            <div className="flex items-start gap-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-success-soft text-success">
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <span className={ui.badgeSuccess}>Active</span>
                <h2 className="mt-2 text-[18px] font-semibold text-ink">
                  Revluma {CHECKOUT_PLANS[stage.plan as PlanId]?.name ?? selection.name} is active
                </h2>
                <p className="mt-1 text-[13.5px] leading-5 text-ink-muted">
                  {stage.recurring
                    ? `Billed ${stage.billingCycle === "annual" ? "yearly" : "monthly"} in USD. Automatic renewal is active and you can cancel anytime.`
                    : `Your ${stage.billingCycle === "annual" ? "year" : "month"} is active in USD. One-off payment methods do not auto-renew — we will remind you before your period ends.`}
                </p>
              </div>
            </div>
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => navigate("/dashboard/overview", { replace: true })}
                className={ui.primaryButton}
              >
                Go to dashboard
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => navigate("/dashboard/settings/billing", { replace: true })}
                className={ui.secondaryButton}
              >
                View billing
              </button>
            </div>
          </section>
        ) : (
          <>
            <section
              aria-label="Order summary"
              className="mt-6 rounded-2xl border border-line bg-panel p-6"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                    Plan
                  </p>
                  <p className="mt-1 text-[18px] font-semibold text-ink" data-testid="checkout-plan">
                    Revluma {selection.name}
                  </p>
                  <p className="text-[13px] text-ink-muted">
                    {selection.cycle === "annual"
                      ? `${usd(selection.perMonth)}/month, billed yearly`
                      : "Billed monthly"}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[24px] font-semibold tabular-nums text-ink" data-testid="checkout-total">
                    {usd(selection.total)}
                  </p>
                  <p className="text-[12px] text-ink-muted">
                    USD {selection.cycle === "annual" ? "per year" : "per month"}
                  </p>
                </div>
              </div>

              <dl className="mt-6 space-y-3 border-t border-line pt-5 text-[13.5px]">
                {user?.email ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-ink-muted">Account</dt>
                    <dd className="truncate font-medium text-ink">{user.email}</dd>
                  </div>
                ) : null}
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Currency</dt>
                  <dd className="font-medium text-ink">US dollars (USD)</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Renews</dt>
                  <dd className="font-medium text-ink">
                    {selection.cycle === "annual" ? "Every year" : "Every month"}, cancel anytime
                  </dd>
                </div>
              </dl>

              <div className="mt-5 border-t border-line pt-5">
                <p className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                  Accepted payment methods
                </p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {ACCEPTED_CHECKOUT_BRANDS.map((brand) => (
                    <PaymentBrandLogo key={brand} brand={brand} size="md" labelled />
                  ))}
                </div>
                <p className="mt-2.5 text-[12.5px] leading-5 text-ink-muted">
                  Cards, Apple Pay, Google Pay, bank, USSD, bank transfer and mobile money are offered where Paystack supports them. Applicable tax and workspace credit are calculated server-side.
                </p>
              </div>
            </section>

            {stage.kind === "idle" && stage.notice ? (
              <div
                role="status"
                className="mt-5 rounded-xl border border-line-strong bg-panel px-4 py-3 text-[13px] text-ink-soft"
              >
                {stage.notice}
              </div>
            ) : null}

            {stage.kind === "bank_transfer_pending" ? (
              <div
                role="status"
                data-testid="checkout-transfer-pending"
                className="mt-5 rounded-xl border border-warning-line bg-warning-soft px-4 py-3.5 text-[13px] text-warning"
              >
                <div className="flex items-start gap-2.5">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="font-semibold">Awaiting bank transfer confirmation</p>
                    <p className="leading-5">{stage.message}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void verifyReference(stage.reference, null, stage.checks)}
                        className={ui.secondaryButton}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Check payment status
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate("/dashboard/settings/billing")}
                        className={ui.ghostButton}
                      >
                        Go to billing
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {stage.kind === "error" ? (
              <div
                role="alert"
                className="mt-5 space-y-2.5 rounded-xl border border-danger-line bg-danger-soft px-4 py-3 text-[13px] text-danger"
              >
                <p>{stage.message}</p>
                {stage.fallbackUrl ? (
                  <a
                    href={stage.fallbackUrl}
                    className="inline-flex items-center gap-1.5 font-semibold underline underline-offset-4"
                  >
                    Open Paystack hosted page instead
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => void handlePay()}
              disabled={busy || stage.kind === "bank_transfer_pending"}
              className={cn(ui.primaryButton, "mt-6 h-12 w-full rounded-xl text-[14.5px]")}
            >
              {stage.kind === "opening" ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Preparing checkout…
                </>
              ) : stage.kind === "modal_open" ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Complete payment in Paystack…
                </>
              ) : stage.kind === "verifying" ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Confirming payment…
                </>
              ) : (
                <>
                  <Lock className="h-4 w-4" aria-hidden="true" />
                  Pay {usd(selection.total)} now
                </>
              )}
            </button>

            <div className="mt-4 flex items-center justify-center gap-2 text-[12.5px] text-ink-muted">
              <ShieldCheck className="h-4 w-4 text-success" aria-hidden="true" />
              <span>Payments are processed and secured by Paystack (PCI DSS Level 1).</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default Checkout;
