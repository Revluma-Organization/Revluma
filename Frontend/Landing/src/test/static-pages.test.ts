import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO = resolve(__dirname, "../../../..");
const FRONTEND = resolve(REPO, "Frontend");

function collectHtmlFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", "dashboard", "landing-hero", ".git"].includes(entry.name)) continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectHtmlFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      results.push(full);
    }
  }
  return results;
}

describe("Static marketing & dashboard HTML hygiene", () => {
  it("contains zero Lorem ipsum placeholder copy across Frontend HTML pages", () => {
    const htmlFiles = collectHtmlFiles(FRONTEND);
    expect(htmlFiles.length).toBeGreaterThan(0);
    for (const file of htmlFiles) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toMatch(/lorem\s+ipsum/i);
    }
  });

  it("removes legacy truncated/empty static HTML stubs and redirects them cleanly in vercel.json", () => {
    const removed = [
      "company/about.html",
      "pages/about.html",
      "pages/blog.html",
      "pages/cookieSettings.html",
      "pages/docs.html",
      "pages/docs_template.html",
    ];
    for (const rel of removed) {
      expect(existsSync(resolve(FRONTEND, rel))).toBe(false);
    }

    const vercel = JSON.parse(readFileSync(resolve(REPO, "vercel.json"), "utf8")) as {
      redirects: Array<{ source: string; destination: string; permanent?: boolean }>;
    };
    const redirectMap = new Map(vercel.redirects.map((r) => [r.source, r.destination]));
    expect(redirectMap.get("/pages/about")).toBe("/");
    expect(redirectMap.get("/pages/about.html")).toBe("/");
    expect(redirectMap.get("/pages/blog")).toBe("/updates");
    expect(redirectMap.get("/pages/blog.html")).toBe("/updates");
    expect(redirectMap.get("/pages/docs")).toBe("/#faq");
    expect(redirectMap.get("/pages/docs.html")).toBe("/#faq");
    expect(redirectMap.get("/pages/docs_template")).toBe("/");
    expect(redirectMap.get("/pages/cookieSettings")).toBe("/pages/privacyPolicy#cookies");
    expect(redirectMap.get("/pages/cookieSettings.html")).toBe("/pages/privacyPolicy#cookies");
  });

  it("keeps Frontend/Dashboard/index.html free of scaffold TODO comments and duplicate favicon tags", () => {
    const dashHtml = readFileSync(resolve(FRONTEND, "Dashboard/index.html"), "utf8");
    expect(dashHtml).not.toMatch(/TODO:/i);
    const iconMatches = dashHtml.match(/rel="icon"/g) ?? [];
    expect(iconMatches.length).toBe(1);
  });
});
