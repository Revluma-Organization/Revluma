import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { formatWelcomeGreeting, getGreetingPeriod } from "@/lib/commandCenterWelcome";

/**
 * The Overview header greets the merchant by time of day.
 *
 * The greeting is derived from `formatWelcomeGreeting`, which already had
 * timezone-aware coverage in `CommandCenterWelcomeSection.test.tsx`. These
 * cases pin the two things the *page* depends on: the greeting is always
 * present for every period, and the name is never invented.
 */
describe("Overview greeting", () => {
  const period = (iso: string, tz = "UTC") =>
    getGreetingPeriod(new Date(iso), tz);

  it("covers every period of the day", () => {
    expect(period("2026-12-04T08:30:00Z")).toBe("morning");
    expect(period("2026-12-04T13:15:00Z")).toBe("afternoon");
    expect(period("2026-12-04T20:45:00Z")).toBe("evening");
    // 04:00 is still "evening" — the morning boundary is 05:00, so a merchant
    // working late is not greeted with "Good morning" at 4am.
    expect(period("2026-12-04T04:00:00Z")).toBe("evening");
  });

  it("greets with the merchant's name when one is recorded", () => {
    const greeting = formatWelcomeGreeting(
      { full_name: "Ada Lovelace" },
      null,
      new Date("2026-12-04T08:30:00Z"),
    );
    expect(greeting.text).toBe("Good morning, Ada");
    expect(greeting.merchantName).toBe("Ada");
  });

  it("degrades to a bare greeting rather than inventing a name", () => {
    const greeting = formatWelcomeGreeting(null, null, new Date("2026-12-04T13:15:00Z"));
    expect(greeting.text).toBe("Good afternoon");
    expect(greeting.merchantName).toBeNull();
    // The failure mode this guards: "Good afternoon, undefined".
    expect(greeting.text).not.toMatch(/undefined|null|, $/);
  });

  it("never greets with an email address", () => {
    const greeting = formatWelcomeGreeting(
      { full_name: "ada@example.com" },
      null,
      new Date("2026-12-04T20:45:00Z"),
    );
    expect(greeting.text).toBe("Good evening");
    expect(greeting.merchantName).toBeNull();
  });
});
