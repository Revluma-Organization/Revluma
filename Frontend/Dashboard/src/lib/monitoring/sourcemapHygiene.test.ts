import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * A leaked source map is not recoverable.
 *
 * The Sentry upload plugin removes maps only after a *successful* upload. On a
 * bad or revoked token it leaves them on disk — and on Vercel the output
 * directory is what gets published, so anyone could request the `.map` and read
 * the dashboard's source, including anything that touches merchant revenue.
 *
 * This is a static check because the failure is a configuration one: it asserts
 * the config still builds maps as `hidden`, still gates the upload on a token,
 * and still runs the strip plugin last. Those three facts together are the
 * guarantee; a behavioural test needs a real Vercel build to be meaningful.
 */

const config = readFileSync(resolve(process.cwd(), "vite.config.ts"), "utf8");

describe("source map hygiene", () => {
  it("emits hidden source maps rather than public ones", () => {
    // "hidden" writes the .map without the //# sourceMappingURL comment.
    // Plain `true` would advertise the map to every browser that loads the app.
    expect(config).toContain('sourcemap: Boolean(process.env.SENTRY_AUTH_TOKEN) ? "hidden" : false');
    expect(config).not.toMatch(/sourcemap:\s*true/);
  });

  it("only enables the upload plugin when a token is present", () => {
    // A missing or bad token must degrade to minified stacks, never fail a
    // deploy. An unconditional plugin would gate every build on Sentry.
    expect(config).toMatch(/process\.env\.SENTRY_AUTH_TOKEN\s*&&/);
    expect(config).toContain('assets: "upload"');
  });

  it("strips maps after upload, as the last plugin", () => {
    const plugins = config.slice(config.indexOf("plugins: ["));
    const stripIndex = plugins.indexOf("stripSourceMaps()");
    const sentryIndex = plugins.indexOf("...sentrySourceMaps");
    expect(stripIndex).toBeGreaterThan(-1);
    expect(sentryIndex).toBeGreaterThan(-1);
    // closeBundle hooks run in array order: stripping before the upload has
    // run would leave Sentry with nothing to symbolicate.
    expect(stripIndex).toBeGreaterThan(sentryIndex);
  });

  it("resolves the output directory instead of assuming one", () => {
    // Vercel builds with --outDir ../dashboard; a local build writes to dist/.
    // A hardcoded path cleans the wrong folder and the leak survives a test
    // that appears to pass.
    expect(config).toContain("configResolved");
    expect(config).toContain("config.build.outDir");
  });
});
