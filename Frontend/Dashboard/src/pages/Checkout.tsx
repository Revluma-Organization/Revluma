import { useCallback, useEffect, useRef, useState, type FC } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { PaymentBrandLogo, type PaymentBrand } from "@/components/billing/PaymentBrandLogo";
import { ApiError } from "@/lib/api";
import {
  TRIAL_DAYS,
  fetchSubscription,
  formatBillingDate,
  initializeCheckout,
  syncShopifyBilling,
  verifyCheckoutPayment,
} from "@/lib/billing";
import { queryClient } from "@/lib/queryClient";
import { navigateTopOrAppBridge } from "@/lib/shopify/appBridge";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/authStore";

// All subscriptions are processed natively through Shopify App Billing.
// Revluma redirects to Shopify's approval confirmation URL (`confirmation_url`)
// and reconciles the active subscription when Shopify redirects back with `?charge_id=...`.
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
  "shopify",
  "visa",
  "mastercard",
  "amex",
  "applepay",
  "paypal",
];

type CheckoutStage =
  | { kind: "idle"; notice?: string }
  | { kind: "opening" }
  | { kind: "confirming"; chargeId: string | null }
  | { kind: "succeeded"; plan: string; billingCycle: string; test?: boolean }
  | { kind: "error"; message: string; needsStore?: boolean; confirmationUrl?: string | null };

export const Checkout: FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((state) => state.user);
  const checkSession = useAuthStore((state) => state.checkSession);

  const query = new URLSearchParams(location.search);
  const state = (location.state || {}) as { plan?: string; cycle?: string };
  const selection = resolveCheckoutSelection(
    state.plan || query.get("plan"),
    state.cycle || query.get("interval") || query.get("cycle"),
  );
  const chargeIdParam = query.get("charge_id");
  const referenceParam = query.get("reference");

  const [stage, setStage] = useState<CheckoutStage>(() =>
    chargeIdParam || referenceParam ? { kind: "confirming", chargeId: chargeIdParam } : { kind: "idle" },
  );
  const [trialInfo, setTrialInfo] = useState<{ daysRemaining: number; trialEndsAt: string | null } | null>(null);
  const mountedRef = useRef(true);
  const handledReturnRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (chargeIdParam || referenceParam) return;
    let active = true;
    fetchSubscription()
      .then((sub) => {
        if (!active || !sub || sub.shopify_billing_active) return;
        const status = String(sub.status || "").toLowerCase();
        if (status !== "trialing" && status !== "in_trial") return;
        const rawDays =
          typeof sub.trial_days_remaining === "number"
            ? sub.trial_days_remaining
            : typeof sub.days_remaining === "number"
              ? sub.days_remaining
              : sub.trial_ends_at
                ? Math.max(0, Math.min(TRIAL_DAYS, Math.ceil((new Date(sub.trial_ends_at).getTime() - Date.now()) / 86_400_000)))
                : 0;
        if (rawDays > 0) {
          setTrialInfo({ daysRemaining: rawDays, trialEndsAt: sub.trial_ends_at ?? null });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [chargeIdParam, referenceParam]);

  const confirmShopifyCharge = useCallback(
    async (chargeId: string | null, reference: string | null) => {
      setStage({ kind: "confirming", chargeId });
      try {
        if (reference && !chargeId) {
          const verified = await verifyCheckoutPayment(reference);
          if (!mountedRef.current) return;
          if (verified.pending) {
            setStage({
              kind: "error",
              message: verified.message,
            });
            return;
          }
          await queryClient.invalidateQueries({ queryKey: ["subscription-state"] });
          await checkSession().catch(() => {});
          if (!mountedRef.current) return;
          setStage({
            kind: "succeeded",
            plan: verified.plan,
            billingCycle: verified.billing_cycle,
          });
          return;
        }

        const synced = await syncShopifyBilling({ chargeId, reference });
        if (!mountedRef.current) return;
        if (!synced.synced || !synced.active) {
          setStage({
            kind: "error",
            needsStore: !synced.synced,
            message: !synced.synced
              ? "Connect your Shopify store before confirming your subscription."
              : "Shopify has not activated this subscription yet. If you declined the charge, you were not billed.",
          });
          return;
        }

        await queryClient.invalidateQueries({ queryKey: ["subscription-state"] });
        await checkSession().catch(() => {});
        if (!mountedRef.current) return;
        setStage({
          kind: "succeeded",
          plan: synced.plan || selection.plan,
          billingCycle: synced.billing_cycle || selection.cycle,
          test: synced.test,
        });
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        const code = err instanceof ApiError ? (err.body as { code?: string } | null)?.code : undefined;
        setStage({
          kind: "error",
          needsStore: code === "SHOPIFY_STORE_REQUIRED",
          message:
            err instanceof Error
              ? err.message
              : "Could not confirm your Shopify subscription yet. Please try again.",
        });
      }
    },
    [checkSession, selection.cycle, selection.plan],
  );

  // When Shopify redirects back to /dashboard/checkout?charge_id=... (or ?reference=...),
  // automatically verify and sync the active subscription.
  useEffect(() => {
    if (handledReturnRef.current) return;
    if (!chargeIdParam && !referenceParam) return;
    handledReturnRef.current = true;
    void confirmShopifyCharge(chargeIdParam, referenceParam);
  }, [chargeIdParam, referenceParam, confirmShopifyCharge]);

  const handleContinueToShopify = async () => {
    setStage({ kind: "opening" });
    try {
      const returnUrl =
        typeof window !== "undefined" ? `${window.location.origin}/dashboard/checkout` : undefined;
      const init = await initializeCheckout(selection.plan, selection.cycle, returnUrl);
      if (!mountedRef.current) return;

      const targetUrl = init.confirmation_url || init.authorization_url;
      if (!targetUrl) {
        setStage({
          kind: "error",
          message: "Shopify did not return a confirmation URL. Please try again.",
        });
        return;
      }

      navigateTopOrAppBridge(targetUrl);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const code = err instanceof ApiError ? (err.body as { code?: string } | null)?.code : undefined;
      setStage({
        kind: "error",
        needsStore: code === "SHOPIFY_STORE_REQUIRED",
        message:
          err instanceof Error
            ? err.message
            : "Could not start Shopify Billing. Check your connection and try again.",
      });
    }
  };

  const busy = stage.kind === "opening" || stage.kind === "confirming";

  return (
    <div className="h-full w-full overflow-y-auto bg-workspace px-4 py-10 text-ink sm:px-6 lg:px-8">
      <div className="mx-auto max-w-xl pb-12">
        <div className="mb-8 flex items-center justify-between">
          <button
            type="button"
            onClick={() => navigate(-1)}
            disabled={stage.kind === "confirming"}
            className={cn(ui.ghostButton, "-ml-2 px-2")}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back</span>
          </button>
          <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-success">
            <Lock className="h-4 w-4" aria-hidden="true" />
            <span>Shopify App Billing</span>
          </div>
        </div>

        <h1 className="text-[1.625rem] font-semibold leading-tight tracking-[-0.025em] text-ink">
          {stage.kind === "confirming" ? "Confirming subscription" : "Review and subscribe"}
        </h1>
        <p className="mt-1 text-[13.5px] leading-5 text-ink-muted">
          You&apos;ll approve this subscription directly inside Shopify Admin — charges appear on your regular Shopify invoice.
        </p>

        {stage.kind === "succeeded" ? (
          <section
            aria-label="Subscription confirmed"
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
                  Billed {stage.billingCycle === "annual" ? "yearly" : "monthly"} in USD through Shopify App Billing. You can manage or cancel anytime from Settings → Billing or Shopify Admin.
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
        ) : stage.kind === "confirming" ? (
          <section
            aria-label="Verifying subscription"
            data-testid="checkout-confirming"
            className="mt-6 flex items-center gap-3 rounded-2xl border border-line bg-panel p-6"
          >
            <Loader2 className="h-5 w-5 animate-spin text-brand-strong" aria-hidden="true" />
            <div>
              <p className="text-[14px] font-semibold text-ink">Confirming your subscription with Shopify…</p>
              <p className="mt-0.5 text-[13px] text-ink-muted">This only takes a moment.</p>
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
                  <dt className="text-ink-muted">Billing provider</dt>
                  <dd className="font-medium text-ink">Shopify App Billing</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Currency</dt>
                  <dd className="font-medium text-ink">US dollars (USD)</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Renews</dt>
                  <dd className="font-medium text-ink">
                    {selection.cycle === "annual" ? "Every 365 days" : "Every 30 days"}, cancel anytime
                  </dd>
                </div>
                {trialInfo ? (
                  <>
                    <div className="flex justify-between gap-4">
                      <dt className="text-ink-muted">Free trial remaining</dt>
                      <dd className="font-medium text-success" data-testid="checkout-trial-days">
                        {trialInfo.daysRemaining} {trialInfo.daysRemaining === 1 ? "day" : "days"} left
                        {trialInfo.trialEndsAt && formatBillingDate(trialInfo.trialEndsAt)
                          ? ` (ends ${formatBillingDate(trialInfo.trialEndsAt)})`
                          : ""}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-ink-muted">Due today</dt>
                      <dd className="font-medium text-ink">$0.00 (billed {usd(selection.total)} after trial)</dd>
                    </div>
                  </>
                ) : null}
              </dl>

              <div className="mt-5 border-t border-line pt-5">
                <p className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                  Accepted via Shopify Billing
                </p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {ACCEPTED_CHECKOUT_BRANDS.map((brand) => (
                    <PaymentBrandLogo key={brand} brand={brand} size="md" labelled />
                  ))}
                </div>
                <p className="mt-2.5 text-[12.5px] leading-5 text-ink-muted">
                  Billed securely through the payment method on your Shopify store account. Revluma never collects or sees your card number.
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

            {stage.kind === "error" ? (
              <div
                role="alert"
                className="mt-5 space-y-2.5 rounded-xl border border-danger-line bg-danger-soft px-4 py-3 text-[13px] text-danger"
              >
                <p>{stage.message}</p>
                <div className="flex flex-wrap gap-3">
                  {stage.needsStore ? (
                    <Link
                      to="/dashboard/integrations"
                      className="inline-flex items-center gap-1.5 font-semibold underline underline-offset-4"
                    >
                      Connect Shopify store
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  ) : null}
                  {chargeIdParam ? (
                    <button
                      type="button"
                      onClick={() => void confirmShopifyCharge(chargeIdParam, referenceParam)}
                      className="inline-flex items-center gap-1.5 font-semibold underline underline-offset-4"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Check status again
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => void handleContinueToShopify()}
              disabled={busy}
              className={cn(ui.primaryButton, "mt-6 h-12 w-full rounded-xl text-[14.5px]")}
            >
              {stage.kind === "opening" ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Opening Shopify confirmation…
                </>
              ) : (
                <>
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  {trialInfo
                    ? "Start free trial & approve in Shopify"
                    : `Approve ${usd(selection.total)} in Shopify`}
                </>
              )}
            </button>

            <div className="mt-4 flex items-center justify-center gap-2 text-[12.5px] text-ink-muted">
              <ShieldCheck className="h-4 w-4 text-success" aria-hidden="true" />
              <span>Processed natively by Shopify App Billing on your Shopify invoice.</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default Checkout;
