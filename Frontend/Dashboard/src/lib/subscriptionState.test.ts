import { describe, expect, it } from "vitest";
import {
  REMINDER_THRESHOLD_DAYS,
  bannerCopy,
  bannerToneFor,
  snapshotFromBlock,
  snapshotFromSubscription,
  type SubscriptionSnapshot,
} from "./subscriptionState";

const base: SubscriptionSnapshot = {
  status: "trialing",
  read_only: false,
  days_remaining: 5,
  trial_ends_at: "2026-12-11T00:00:00Z",
  plan: "starter",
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
});

describe("past_due", () => {
  const pastDue: SubscriptionSnapshot = {
    status: "past_due",
    read_only: false,
    days_remaining: 2,
    trial_ends_at: null,
    plan: "starter",
  };

  it("is urgent even though the workspace still works", () => {
    // Access is fine for a few days, but a card problem is the most
    // time-sensitive thing on the page. Nobody reads the email.
    expect(bannerToneFor(pastDue)).toBe("warning");
  });

  it("says what still works and what to do", () => {
    const copy = bannerCopy(pastDue);
    expect(copy.title).toMatch(/could not charge/i);
    expect(copy.detail).toMatch(/still works/i);
    expect(copy.action).toBe("Update payment");
  });

  it("uses the singular for one day of grace", () => {
    expect(bannerCopy({ ...pastDue, days_remaining: 1 }).detail).toContain("1 day.");
  });

  it("survives a missing grace count without saying 'null days'", () => {
    const copy = bannerCopy({ ...pastDue, days_remaining: null });
    expect(copy.detail).not.toMatch(/null/);
  });

  it("becomes a block once read_only, not a warning", () => {
    expect(bannerToneFor({ ...pastDue, read_only: true, days_remaining: 0 })).toBe("blocked");
  });
});
