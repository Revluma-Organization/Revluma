import { describe, expect, it } from "vitest";
import {
  REMINDER_THRESHOLD_DAYS,
  bannerCopy,
  bannerToneFor,
  snapshotFromBlock,
  snapshotFromSubscription,
  type SubscriptionSnapshot,
} from "./subscriptionState";

const NOW = new Date("2026-12-06T12:00:00Z");

const base: SubscriptionSnapshot = {
  status: "trialing",
  read_only: false,
  days_remaining: 5,
  trial_ends_at: "2026-12-11T00:00:00Z",
  plan: "starter",
  reason: null,
};

describe("bannerToneFor", () => {
  it("shows nothing for an active subscription", () => {
    expect(bannerToneFor({ ...base, status: "active", days_remaining: null })).toBe("none");
    expect(bannerCopy({ ...base, status: "active" }).title).toBe("");
  });

  it("stays quiet early in a trial", () => {
    // A merchant on day two does not need a warning, and showing one teaches
    // them to ignore the banner before it matters.
    expect(bannerToneFor({ ...base, days_remaining: 6 })).toBe("quiet");
  });

  it("warns as the trial closes", () => {
    expect(bannerToneFor({ ...base, days_remaining: REMINDER_THRESHOLD_DAYS })).toBe("warning");
    expect(bannerToneFor({ ...base, days_remaining: 1 })).toBe("warning");
  });

  it("blocks when read-only, whatever the status says", () => {
    expect(bannerToneFor({ ...base, status: "expired", read_only: true, days_remaining: 0 })).toBe("blocked");
    expect(bannerToneFor({ ...base, status: "cancelled", read_only: true })).toBe("blocked");
  });

  it("treats zero days left as blocked even if the flag lags", () => {
    expect(bannerToneFor({ ...base, days_remaining: 0 })).toBe("blocked");
  });

  it("shows nothing when the state is unknown", () => {
    // Never flash a paywall at a merchant whose state has not loaded.
    expect(bannerToneFor(null)).toBe("none");
    expect(bannerToneFor(undefined)).toBe("none");
  });
});

describe("bannerCopy", () => {
  it("always names what still works, never only what stopped", () => {
    // A merchant who believes they lost everything does not visit billing,
    // they leave. Every blocked variant has to say the data is safe.
    const expired = bannerCopy({ ...base, status: "expired", read_only: true, days_remaining: 0 });
    expect(expired.detail).toMatch(/still here/i);
    const cancelled = bannerCopy({ ...base, status: "cancelled", read_only: true });
    expect(cancelled.detail).toMatch(/still see everything/i);
  });

  it("uses the singular for one day left", () => {
    expect(bannerCopy({ ...base, days_remaining: 1 }).title).toBe("1 day left in your trial");
    expect(bannerCopy({ ...base, days_remaining: 2 }).title).toBe("2 days left in your trial");
  });

  it("offers an action for every state that needs one", () => {
    expect(bannerCopy({ ...base, status: "expired", read_only: true }).action).toBe("Choose a plan");
    expect(bannerCopy({ ...base, status: "cancelled", read_only: true }).action).toBe("Reactivate");
  });

  it("names the right failure, not just 'expired'", () => {
    // Three stories end in read-only and they need different actions: a lapsed
    // trial is a purchase, a dead card is a card form.
    const card = bannerCopy({ ...base, status: "expired", read_only: true, reason: "past_due_grace_exhausted" });
    expect(card.action).toBe("Update payment");
    expect(card.detail).toMatch(/still here/i);
    const renewal = bannerCopy({ ...base, status: "expired", read_only: true, reason: "period_ended" });
    expect(renewal.title).toMatch(/renew/i);
    expect(renewal.action).toBe("Renew plan");
  });
});

describe("snapshotFromBlock", () => {
  it("reads a 402 into a read-only snapshot", () => {
    const snapshot = snapshotFromBlock(402, {
      code: "SUBSCRIPTION_EXPIRED",
      error: "Your trial has ended.",
      data: { state: "expired", read_only: true, days_remaining: 0, trial_ends_at: null },
    });
    expect(snapshot?.read_only).toBe(true);
    expect(snapshot?.status).toBe("expired");
  });

  it("keeps the reason the server gave", () => {
    const snapshot = snapshotFromBlock(402, {
      code: "SUBSCRIPTION_EXPIRED",
      error: "Card declined.",
      data: { state: "expired", read_only: true, days_remaining: 0, trial_ends_at: null, reason: "past_due_grace_exhausted" },
    });
    expect(snapshot?.reason).toBe("past_due_grace_exhausted");
    expect(bannerCopy(snapshot!).action).toBe("Update payment");
  });

  it("defaults to expired when the body is thin", () => {
    expect(snapshotFromBlock(402, { code: "SUBSCRIPTION_EXPIRED" })?.status).toBe("expired");
    expect(snapshotFromBlock(402, null)?.status).toBe("expired");
  });

  it("ignores every other status", () => {
    // A 500 or 403 is not a billing problem, and sending a merchant to
    // checkout to fix an outage would be worse than the outage.
    for (const status of [401, 403, 500, 200, 0]) {
      expect(snapshotFromBlock(status, { code: "SUBSCRIPTION_EXPIRED" })).toBeNull();
    }
  });
});

describe("snapshotFromSubscription", () => {
  it("returns null rather than guessing an unknown status", () => {
    expect(snapshotFromSubscription({ status: "weird" })).toBeNull();
    expect(snapshotFromSubscription(null)).toBeNull();
  });

  it("infers read-only for expired and cancelled even without the flag", () => {
    // Guards against an older cached response that predates `read_only`.
    expect(snapshotFromSubscription({ status: "expired" })?.read_only).toBe(true);
    expect(snapshotFromSubscription({ status: "cancelled" })?.read_only).toBe(true);
    expect(snapshotFromSubscription({ status: "trialing" })?.read_only).toBe(false);
  });

  it("computes the trial from the date, not the stored status", () => {
    const snapshot = snapshotFromSubscription(
      { status: "trialing", trial_ends_at: "2026-12-10T00:00:00Z", plan: "starter" },
      NOW,
    );
    expect(snapshot?.status).toBe("trialing");
    expect(snapshot?.read_only).toBe(false);
    expect(snapshot?.days_remaining).toBe(4);
  });

  it("counts a trial that has hours left as live, not expired", () => {
    const snapshot = snapshotFromSubscription({ status: "trialing", trial_ends_at: "2026-12-06T18:00:00Z" }, NOW);
    expect(snapshot?.status).toBe("trialing");
    expect(snapshot?.days_remaining).toBe(1);
  });

  it("treats a period-ended active subscription as read-only, as the server does", () => {
    const snapshot = snapshotFromSubscription(
      { status: "active", current_period_end: "2026-12-01T00:00:00Z" },
      NOW,
    );
    expect(snapshot?.status).toBe("expired");
    expect(snapshot?.read_only).toBe(true);
    expect(snapshot?.reason).toBe("period_ended");
  });

  it("never overrules the server into 'paid' when it says read_only", () => {
    const snapshot = snapshotFromSubscription({ status: "active", read_only: true, reason: "period_ended" }, NOW);
    expect(snapshot?.read_only).toBe(true);
    expect(snapshot?.status).toBe("expired");
  });

  it("keeps a live past_due inside its grace window writable", () => {
    const snapshot = snapshotFromSubscription({ status: "past_due", days_remaining: 2, read_only: false }, NOW);
    expect(snapshot?.status).toBe("past_due");
    expect(snapshot?.read_only).toBe(false);
    expect(snapshot?.days_remaining).toBe(2);
  });

  it("reads an exhausted grace window as an expired card failure", () => {
    const snapshot = snapshotFromSubscription({ status: "past_due", days_remaining: 0, read_only: true }, NOW);
    expect(snapshot?.status).toBe("expired");
    expect(snapshot?.reason).toBe("past_due_grace_exhausted");
    expect(bannerCopy(snapshot!).action).toBe("Update payment");
  });
});

/**
 * The regression that prompted this module's rewrite.
 *
 * These are the exact rows in production on 2026-12-06: five of six
 * organizations had `trial_ends_at` in the past while `status` still read
 * `trialing`, because nothing writes `expired`. The dashboard reproduced the
 * row verbatim and rendered nothing at all, so an expired merchant saw a
 * normal, fully functional-looking page until a write failed.
 */
describe("stale rows from production", () => {
  const rows = [
    { name: "Revluma test Store", trial_ends_at: "2026-12-03T21:31:45.008+00:00" },
    { name: "Afolabismart", trial_ends_at: "2026-12-03T20:13:00+00:00" },
    { name: "Outfeat", trial_ends_at: "2026-12-04T22:32:00+00:00" },
    { name: "Store", trial_ends_at: "2026-10-14T07:41:00+00:00" },
  ];

  for (const row of rows) {
    it(`shows a blocked banner for ${row.name}`, () => {
      // Exactly what GET /billing/subscription returned before the backend
      // started computing `status`: stored status, no read_only, no days.
      const snapshot = snapshotFromSubscription({ status: "trialing", trial_ends_at: row.trial_ends_at }, NOW);
      expect(snapshot?.read_only).toBe(true);
      expect(bannerToneFor(snapshot)).toBe("blocked");
      expect(bannerCopy(snapshot!).title).toBe("Your trial has ended");
    });
  }

  it("still leaves a genuine trial alone", () => {
    // Casa Carlini against its created_at + 7d fallback.
    const snapshot = snapshotFromSubscription({ status: "trialing", trial_ends_at: "2026-12-10T08:00:00Z" }, NOW);
    expect(snapshot?.read_only).toBe(false);
    expect(bannerToneFor(snapshot)).toBe("quiet");
  });

  it("renders nothing rather than a paywall when the date is missing", () => {
    // A workspace whose row predates `trial_ends_at` should not be accused of
    // non-payment; the server computes it from created_at and sends a date.
    const snapshot = snapshotFromSubscription({ status: "trialing" }, NOW);
    expect(snapshot?.read_only).toBe(false);
    expect(bannerToneFor(snapshot)).toBe("none");
  });
});

/**
 * Refunds and chargebacks.
 *
 * Neither had a code path before: a refunded charge left the workspace writable
 * forever, and a chargeback never reached the product at all. The banner now has
 * to distinguish "your money came back" from "your trial ran out", because the
 * merchant's next action is different in each case.
 */
describe("refunded charges", () => {
  it("blocks, and says the money came back rather than that the trial ended", () => {
    const snapshot = snapshotFromSubscription({ status: "refunded", plan: "starter", read_only: true }, NOW);
    expect(snapshot?.status).toBe("refunded");
    expect(snapshot?.read_only).toBe(true);
    expect(bannerToneFor(snapshot)).toBe("blocked");
    const copy = bannerCopy(snapshot!);
    expect(copy.title).toMatch(/refunded/i);
    expect(copy.detail).toMatch(/still here/i);
    expect(copy.title).not.toMatch(/trial/i);
  });

  it("is never confused with a cancelled subscription", () => {
    const refunded = bannerCopy({ ...base, status: "refunded", read_only: true, reason: "refunded" });
    const cancelled = bannerCopy({ ...base, status: "cancelled", read_only: true, reason: "cancelled" });
    expect(refunded.title).not.toBe(cancelled.title);
    expect(refunded.detail).not.toBe(cancelled.detail);
  });

  it("reads a 402 carrying the refund code", () => {
    const snapshot = snapshotFromBlock(402, { code: "SUBSCRIPTION_REFUNDED", error: "Read-only." });
    expect(snapshot?.status).toBe("refunded");
    expect(snapshot?.read_only).toBe(true);
    expect(bannerCopy(snapshot!).action).toBe("Choose a plan");
  });

  it("a refunded subscription never renders as a live trial", () => {
    // The failure mode this replaces: `refunded` fell through to the trial
    // branch, and a stale `trial_ends_at` made it look like an ordinary
    // countdown while the merchant's money had already been returned.
    const snapshot = snapshotFromSubscription(
      { status: "refunded", trial_ends_at: "2027-01-01T00:00:00Z", plan: "starter" },
      NOW,
    );
    expect(snapshot?.status).toBe("refunded");
    expect(snapshot?.read_only).toBe(true);
    expect(bannerToneFor(snapshot)).toBe("blocked");
  });
});
