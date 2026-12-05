import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * Reporting must be inert by default and must never throw.
 *
 * Every build without `VITE_SENTRY_DSN` — CI, previews, a fresh clone — takes
 * the disabled path. If that path threw, it would break the app rather than
 * merely leaving it unmonitored, which is a far worse failure. These tests pin
 * both halves: no DSN means no work, and the ErrorBoundary capture path is
 * safe to call when nothing is configured.
 */

describe("sentry monitoring (unconfigured)", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reports itself as not configured without a DSN", async () => {
    const mod = await import("./sentry");
    expect(mod.sentryConfigured).toBe(false);
  });

  it("initSentry resolves to null instead of loading the SDK", async () => {
    const mod = await import("./sentry");
    await expect(mod.initSentry()).resolves.toBeNull();
  });

  it("captureBoundaryError is a safe no-op", async () => {
    const mod = await import("./sentry");
    await expect(
      mod.captureBoundaryError(new Error("boom"), "  at <Overview>", "/dashboard/overview"),
    ).resolves.toBeUndefined();
  });

  it("is idempotent — repeated init does not re-load the SDK", async () => {
    const mod = await import("./sentry");
    const first = await mod.initSentry();
    const second = await mod.initSentry();
    expect(first).toBeNull();
    expect(second).toBeNull();
  });
});
