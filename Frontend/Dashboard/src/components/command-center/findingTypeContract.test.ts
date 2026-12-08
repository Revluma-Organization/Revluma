import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The type half of the optional-field contract.
 *
 * Three production outages on `/dashboard/overview` had the same root cause: a
 * field the backend can omit was declared as required on `Finding`. TypeScript
 * believed the declaration, so `tsc` accepted an unguarded
 * `.confidence.classification.replaceAll(...)` — and users got a blank screen.
 * Marking the fields optional is not enough on its own: with `strictNullChecks`
 * off, `confidence?: X` and `confidence: X` are indistinguishable, so nothing
 * is actually enforced.
 *
 * `Overview.missingFields.test.tsx` proves the guards work at runtime. This
 * file asserts the compile-time half stays in place, because the cheapest
 * "fix" for a future type error is to delete the setting that produced it.
 */

// Vitest runs with the dashboard package as its working directory; `import`
// .meta.url is not a file URL under the jsdom environment.
function read(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

describe("finding type contract", () => {
  it("enforces null checking on the app project", () => {
    const config = read("tsconfig.app.json");
    // Without this, optional and required are the same type and the compiler
    // cannot protect anything below.
    expect(config).toMatch(/"strictNullChecks"\s*:\s*true/);
  });

  it("declares the wire-optional finding fields as optional", () => {
    const types = read("src/components/command-center/types.ts");
    const findingBlock = types.slice(types.indexOf("export type Finding"));

    // Fields seen absent in real payloads. If any of these becomes required
    // again, an unguarded read stops being a compile error.
    for (const field of ["category", "reporting_period", "confidence", "lifecycle", "evidence"]) {
      expect(findingBlock, `${field} must stay optional on Finding`).toMatch(
        new RegExp(`^\\s*${field}\\?:`, "m"),
      );
    }
  });

  it("does not carry a blanket suppression of the checks", () => {
    const types = read("src/components/command-center/types.ts");
    expect(types).not.toMatch(/@ts-nocheck/);
    expect(types).not.toMatch(/@ts-ignore/);
  });

  it("keeps the type check wired into the build pipeline", () => {
    // `vite build` does not type-check, so the script is what CI runs.
    const pkg = JSON.parse(read("package.json")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.typecheck).toContain("tsconfig.app.json");
  });
});
