import { describe, expect, it } from "vitest";
import {
  PLAN_CATALOG, describePayment, expiryStatus, formatExpiry, formatMoney, fromBackendCycle, invoiceDocumentHtml, invoicesToCsv,
  planById, planCta, planStateOf, toBackendCycle, type SubscriptionSummary,
} from "./billing";
import { invoice } from "./billing.fixtures";

const plan = (id: string) => planById(id)!;
const sub = (over: Partial<SubscriptionSummary>): SubscriptionSummary => ({ plan: "starter", billing_cycle: "monthly", status: "active", current_period_end: null, ...over });


describe("plan catalog", () => {
  it("matches the public pricing page", () => {
    expect(PLAN_CATALOG.map((entry) => entry.id)).toEqual(["starter", "premium", "enterprise"]);
    expect(plan("starter").price).toEqual({ monthly: 19, yearly: 15 });
    expect(plan("premium").price).toEqual({ monthly: 29, yearly: 23 });
    expect(plan("premium").recommended).toBe(true);
    expect(plan("enterprise").price).toBeNull();
    // Team seats are not sold while team members are off.
    expect(PLAN_CATALOG.flatMap((entry) => entry.features).join(" ")).not.toMatch(/team members|permissions/i);
    expect(planById("growth")?.id).toBe("starter");
    expect(planById("scale")?.id).toBe("premium");
  });

  it("maps billing cycles to the backend's names", () => {
    expect(toBackendCycle("yearly")).toBe("annual");
    expect(fromBackendCycle("annual")).toBe("yearly");
    expect(fromBackendCycle(null)).toBe("monthly");
  });
});

describe("plan actions", () => {
  it("routes all initial plan choices and workspace trials through one Shopify checkout flow, and sales for Enterprise", () => {
    expect(planCta(plan("starter"), null, "monthly")).toEqual({ kind: "checkout", label: "Start free trial" });
    expect(planCta(plan("starter"), sub({ plan: "free" }), "monthly")).toEqual({ kind: "checkout", label: "Start free trial" });
    expect(planCta(plan("starter"), sub({ plan: "free", status: "trialing", trial_ends_at: "2026-12-20T00:00:00Z" }), "monthly")).toEqual({ kind: "checkout", label: "Subscribe now" });
    expect(planCta(plan("enterprise"), sub({}), "monthly")).toEqual({ kind: "contact", label: "Contact sales" });
  });

  it("marks the current plan and labels upgrades and switches", () => {
    const active = sub({ plan: "starter", billing_cycle: "monthly", status: "active" });
    expect(planCta(plan("starter"), active, "monthly")).toEqual({ kind: "current", label: "Current plan" });
    // A live plan changes in place: `/plan-change` charges the prorated
    // difference against the saved card. Routing these to `/checkout` — as this
    // did — hits the server's "already on an active plan" 409 and goes nowhere.
    expect(planCta(plan("starter"), active, "yearly")).toEqual({ kind: "change", label: "Switch to yearly", direction: "same" });
    expect(planCta(plan("premium"), active, "monthly")).toEqual({ kind: "change", label: "Upgrade to Premium", direction: "upgrade" });
    expect(planCta(plan("starter"), sub({ plan: "premium" }), "monthly")).toEqual({
      kind: "change", label: "Switch to Starter", quiet: true, direction: "downgrade",
    });
    expect(planCta(plan("premium"), sub({ plan: "premium", status: "trialing" }), "monthly")).toEqual({ kind: "checkout", label: "Subscribe now" });
    expect(planCta(plan("premium"), sub({ plan: "premium", status: "cancelled" }), "monthly").label).toBe("Resubscribe");
  });

  it("reads subscription states", () => {
    expect(planStateOf(null)).toBe("none");
    expect(planStateOf(sub({ status: "in_trial" }))).toBe("trialing");
    expect(planStateOf(sub({ plan: "free", status: "trialing", days_remaining: 5, trial_ends_at: "2099-01-10T00:00:00Z" }))).toBe("trialing");
    expect(planStateOf(sub({ plan: "free", status: "expired", read_only: true }))).toBe("expired");
    expect(planStateOf(sub({ status: "past_due" }))).toBe("past_due");
    expect(planStateOf(sub({ status: "canceled" }))).toBe("cancelled");
  });

  it("does not call a lapsed trial a 'free trial' on the billing page", () => {
    // The settings page and the shell banner have to agree about the same
    // account. This row is verbatim from production: stored `trialing`, date
    // four days gone.
    const now = new Date("2026-12-06T12:00:00Z");
    const lapsed = sub({ status: "trialing", trial_ends_at: "2026-12-03T21:31:45.008Z" });
    expect(planStateOf(lapsed, now)).toBe("expired");

    const live = sub({ status: "trialing", trial_ends_at: "2026-12-10T00:00:00Z" });
    expect(planStateOf(live, now)).toBe("trialing");
  });

  it("offers a purchase, not a resubscribe, to an expired trial", () => {
    const now = new Date("2026-12-06T12:00:00Z");
    const lapsed = sub({ status: "trialing", trial_ends_at: "2026-12-03T21:31:45.008Z" });
    // A lapsed trial has no card on file, so this is a first purchase, not a
    // plan change: it goes to checkout, and never claims to resume anything.
    expect(planCta(plan("premium"), lapsed, "monthly")).toEqual({ kind: "checkout", label: "Subscribe now" });
    expect(planStateOf(sub({ status: "active", current_period_end: "2026-12-01T00:00:00Z" }), now)).toBe("expired");
    // Nobody has ever been charged on a lapsed trial, so the label must not
    // claim a subscription is being resumed.
    expect(planCta(plan("starter"), lapsed, "monthly")).toEqual({ kind: "checkout", label: "Subscribe now" });
    expect(planCta(plan("starter"), sub({ status: "cancelled" }), "monthly").label).toBe("Resubscribe");
  });
});

describe("billing formatting", () => {
  it("formats cents, cards and expiry", () => {
    expect(formatMoney(7900)).toBe("$79.00");
    expect(formatMoney(75600, "usd")).toBe("$756.00");
    expect(formatExpiry({ exp_month: 4, exp_year: 2029 })).toBe("04/29");
    expect(formatExpiry({ exp_month: null, exp_year: 2029 })).toBeNull();
    expect(describePayment(invoice.payment.card)).toBe("Mastercard •••• 5559");
    expect(describePayment(null, "bank_transfer")).toBe("Bank transfer");
    expect(describePayment(null, null)).toBe("Shopify Billing");
  });

  it("flags expired and soon-expiring cards", () => {
    const now = new Date(2026, 10, 18);
    expect(expiryStatus({ exp_month: 10, exp_year: 2026 }, now)).toBe("expired");
    expect(expiryStatus({ exp_month: 12, exp_year: 2026 }, now)).toBe("expiring");
    expect(expiryStatus({ exp_month: 11, exp_year: 2026 }, now)).toBe("expiring");
    expect(expiryStatus({ exp_month: 4, exp_year: 2029 }, now)).toBe("ok");
    expect(expiryStatus({ exp_month: null, exp_year: null }, now)).toBe("unknown");
  });
});

describe("invoice export and print", () => {
  it("writes a CSV that cannot run spreadsheet formulas", () => {
    const csv = invoicesToCsv([{ ...invoice, bill_to: invoice.bill_to, plan_name: "=HYPERLINK(\"x\")" }]);
    const [header, row] = csv.split("\r\n");
    expect(header).toContain('"Invoice","Status","Issued"');
    expect(row).toContain('"RVL-202611-3F2A9C1E","paid","2026-11-20"');
    expect(row).toContain('"756.00","USD","Mastercard •••• 5559","RVL-abc"');
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it("builds a printable invoice that escapes merchant-controlled text", () => {
    const html = invoiceDocumentHtml({ ...invoice, bill_to: { name: "<img src=x onerror=alert(1)>", email: null } });
    expect(html).toContain("RVL-202611-3F2A9C1E");
    expect(html).toContain("$756.00");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img src=x");
  });
});
