import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MVP_NAV, NAV } from "@/data/nav";
import { SETTINGS_NAV } from "@/data/settingsNav";
import { buildStaticCommands } from "@/lib/commandPalette/staticCommands";
import { canSeeSettingsItem } from "@/data/settingsNav";
import type { PaletteCommand, CommandContext } from "@/lib/commandPalette/types";

const SRC = resolve(process.cwd(), "src");
const read = (relative: string) => readFileSync(join(SRC, relative), "utf8");

const ROUTES = read("routes/index.tsx");

type RouteEntry = { redirectTo: string | null };

/**
 * Reads `<Route path="x" element={...} />` lines. The element is the rest of
 * the line, because a redirect target (`<Navigate to="/x" />`) itself contains
 * braces and quotes that a naive `(.+?)}` capture would truncate.
 */
function parseRouteLines(source: string): Array<{ path: string; element: string }> {
  return source
    .split("\n")
    .flatMap((line) => {
      const match = /<Route\s+path="([^"]*)"\s+element=\{/.exec(line);
      if (!match) return [];
      return [{ path: match[1], element: line.slice(match.index) }];
    })
    .filter((entry) => entry.path !== "*");
}

/** Every route path actually mounted under /dashboard, plus its target when it redirects. */
function mountedRoutes(): Map<string, RouteEntry> {
  const routes = new Map<string, RouteEntry>();
  for (const { path, element } of parseRouteLines(ROUTES)) {
    const redirect = /<Navigate\s+to="([^"]+)"/.exec(element);
    routes.set(`/dashboard/${path}`, { redirectTo: redirect ? redirect[1] : null });
  }
  return routes;
}

/** The settings child routes, resolved to absolute /dashboard/settings/<slug>. */
function settingsRoutes(): Map<string, RouteEntry> {
  const nested = ROUTES.slice(ROUTES.indexOf('<Route path="settings"'));
  const result = new Map<string, RouteEntry>();
  for (const { path, element } of parseRouteLines(nested)) {
    const redirect = /<Navigate\s+to="([^"]+)"/.exec(element);
    result.set(path === "settings" ? "/dashboard/settings" : `/dashboard/settings/${path}`, {
      redirectTo: redirect ? redirect[1] : null,
    });
  }
  return result;
}

const ALL_ROUTES = mountedRoutes();
for (const [path, entry] of settingsRoutes()) ALL_ROUTES.set(path, entry);
// The dashboard index redirects to overview.
ALL_ROUTES.set("/dashboard", { redirectTo: "overview" });

/** Follow redirects (relative targets resolve against their parent) to a real page. */
function terminalRoute(path: string): string | null {
  let current = path;
  for (let hop = 0; hop < 5; hop += 1) {
    const entry = ALL_ROUTES.get(current);
    if (!entry) return null;
    if (!entry.redirectTo) return current;
    // An index redirect (`<Route index>` -> "overview") resolves against its
    // own layout path; every other redirect in this file is absolute.
    current = entry.redirectTo.startsWith("/")
      ? entry.redirectTo
      : `${current === "/dashboard" ? current : current.replace(/\/[^/]*$/, "")}/${entry.redirectTo}`;
  }
  return null;
}

/** Source files that render a page, for scanning out dead-UI patterns. */
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("no dead ends in the dashboard", () => {
  it("every MVP_NAV destination mounts a page and never redirects", () => {
    for (const item of MVP_NAV) {
      const path = item.to.split("?")[0];
      expect(ALL_ROUTES.has(path), `${item.label} -> ${path} is not mounted`).toBe(true);
      expect(ALL_ROUTES.get(path)?.redirectTo, `${item.label} points at a redirect, not a page`).toBeNull();
    }
  });

  it("every NAV entry either mounts or is deliberately outside the rail", () => {
    for (const item of NAV) {
      const path = item.to.split("?")[0];
      const inRail = MVP_NAV.some((entry) => entry.to === item.to);
      if (!inRail) continue;
      const terminal = terminalRoute(path);
      expect(terminal, `${item.label} has no terminal page`).not.toBeNull();
    }
  });

  it("every settings menu destination mounts a real page", () => {
    for (const item of SETTINGS_NAV.flatMap((group) => group.items)) {
      for (const target of [item.to, ...(item.matches ?? [])]) {
        expect(ALL_ROUTES.has(target), `${item.label} -> ${target} is not mounted`).toBe(true);
        expect(ALL_ROUTES.get(target)?.redirectTo, `${item.label} -> ${target} redirects away`).toBeNull();
      }
    }
  });

  it("sends every redirect route somewhere that eventually renders", () => {
    for (const [path, entry] of ALL_ROUTES) {
      if (!entry.redirectTo) continue;
      expect(terminalRoute(path), `${path} redirect chain never lands on a page`).not.toBeNull();
    }
  });

  it("keeps no placeholder page components in the tree", () => {
    const pages = walk(join(SRC, "pages"));
    const names = pages.map((file) => file.replace(`${SRC}/`, ""));
    expect(names.some((name) => /placeholder/i.test(name))).toBe(false);
    expect(names.some((name) => /woocommerce/i.test(name))).toBe(false);
    for (const file of pages) {
      expect(readFileSync(file, "utf8")).not.toMatch(/\balert\(/);
    }
  });

  it("renders no invented zeros from a timer", () => {
    // A page must fetch its numbers; it may not seed stats from a setTimeout.
    for (const file of walk(join(SRC, "pages"))) {
      const source = readFileSync(file, "utf8");
      expect(source, `${file} fakes data with a timer`).not.toMatch(/setTimeout\([^)]*1500/);
    }
  });

  it("keeps the command palette to mounted destinations", () => {
    const deps = {
      theme: "light" as const,
      toggleTheme: () => {},
      startTour: () => {},
      setNotifOpen: () => {},
      openCopilotWithQuery: () => {},
      openPalette: () => {},
      openMail: () => {},
      openHelp: () => {},
      logout: () => {},
    };
    const commands: PaletteCommand[] = buildStaticCommands(deps);
    const navigations: string[] = [];
    for (const command of commands) {
      const context: CommandContext = {
        navigate: (to) => {
          if (typeof to === "string") navigations.push(to.split("?")[0]);
        },
        close: () => {},
      };
      void command.perform(context);
    }
    for (const path of navigations) {
      expect(terminalRoute(path), `palette command navigates to dead ${path}`).not.toBeNull();
    }
  });

  it("offers help from the palette", () => {
    const commands = buildStaticCommands({
      theme: "light" as const,
      toggleTheme: () => {},
      startTour: () => {},
      setNotifOpen: () => {},
      openCopilotWithQuery: () => {},
      openPalette: () => {},
      openMail: () => {},
      openHelp: () => {},
      logout: () => {},
    });
    const help = commands.filter((command) => command.category === "help");
    expect(help.map((command) => command.id)).toEqual(
      expect.arrayContaining(["help-open-panel", "help-email-support"]),
    );
  });

  it("keeps every shell link (Topbar, Sidebar, breadcrumbs) on a mounted page", () => {
    for (const file of ["components/layout/Topbar.tsx", "components/layout/Sidebar.tsx", "components/layout/DashboardLayout.tsx"]) {
      const source = read(file);
      for (const match of source.matchAll(/to="(\/dashboard[^"]*)"/g)) {
        const path = match[1].split("?")[0].split("#")[0];
        expect(terminalRoute(path), `${file} links to dead ${match[1]}`).not.toBeNull();
      }
    }
  });

  it("mounts a real Settings index instead of an empty frame", () => {
    // `/dashboard/settings` renders SettingsIndex; a nested layout with no
    // index would paint an empty content column.
    expect(ROUTES).toContain("<Route index element={<SettingsIndex />} />");
    expect(read("pages/settings/SettingsLayout.tsx")).toContain("export const SettingsIndex");
  });

  it("hides settings entries from roles that cannot use them", () => {
    const billing = SETTINGS_NAV.flatMap((group) => group.items).find((item) => item.id === "billing");
    expect(billing).toBeDefined();
    expect(canSeeSettingsItem(billing!, "member")).toBe(false);
    expect(canSeeSettingsItem(billing!, "admin")).toBe(true);
  });
});
