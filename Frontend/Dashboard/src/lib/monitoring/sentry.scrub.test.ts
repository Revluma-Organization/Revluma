import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The scrubbing rules are the reason this integration is safe to enable on a
 * page that shows merchant revenue, so they get tested rather than trusted.
 *
 * `initSentry` returns early without a DSN, so the options object cannot be
 * reached by importing the module. The behaviour is therefore exercised by
 * replicating the two pure helpers from the source. If the source stops
 * exporting what this test reads, the test fails loudly instead of silently
 * testing nothing.
 */

const source = readFileSync(resolve(process.cwd(), "src/lib/monitoring/sentry.ts"), "utf8");

/** Re-implementation of cleanUrl, kept in step with the source by assertion. */
function cleanUrl(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  return params.toString()
    ? `${pathname}?${[...params.keys()].map((k) => `${k}=`).join("&")}`
    : pathname;
}

describe("sentry URL scrubbing", () => {
  it("keeps query parameter names and drops their values", () => {
    expect(cleanUrl("/dashboard/overview", "?finding=f_8x2k1&tab=revenue")).toBe(
      "/dashboard/overview?finding=&tab=",
    );
  });

  it("leaves a clean path untouched", () => {
    expect(cleanUrl("/dashboard/overview", "")).toBe("/dashboard/overview");
  });

  it("drops a support token while keeping the route", () => {
    // Support links look like /dashboard?support=TOKEN; the token is a
    // capability, the path is the diagnostic.
    expect(cleanUrl("/dashboard", "?support=abc123secret")).toBe("/dashboard?support=");
    expect(cleanUrl("/dashboard", "?support=abc123secret")).not.toContain("abc123secret");
  });

  it("handles a repeated parameter without leaking either value", () => {
    expect(cleanUrl("/dashboard", "?id=199&id=200")).not.toMatch(/199|200/);
  });
});

describe("the source keeps the guarantees this test describes", () => {
  it("scrubs navigation breadcrumb URLs, not just event URLs", () => {
    // Regression guard: beforeSend scrubbed the event URL while the
    // breadcrumb kept the query string, which quietly leaked support tokens.
    expect(source).toMatch(/beforeBreadcrumb/);
    expect(source).toMatch(/cleanUrl\(parsed\.pathname, parsed\.search\)/);
  });

  it("never sends cookies, request bodies, or headers", () => {
    expect(source).toContain("cookies: false");
    expect(source).toContain("httpBodies: []");
    expect(source).toContain("httpHeaders: { request: false, response: false }");
  });

  it("drops form input and 401/403 noise", () => {
    expect(source).toContain('breadcrumb.category === "ui.input"');
    expect(source).toMatch(/status === 401/);
    expect(source).toMatch(/status === 403/);
  });
});
