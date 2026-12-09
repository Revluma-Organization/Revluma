import { describe, expect, it, vi } from "vitest";
import { buildStaticCommands } from "./staticCommands";
import { SETTINGS_NAV } from "@/data/settingsNav";

const deps = { theme: "light" as const, toggleTheme: vi.fn(), startTour: vi.fn(), setNotifOpen: vi.fn(), openCopilotWithQuery: vi.fn(), openPalette: vi.fn(), openMail: vi.fn(), openHelp: vi.fn(), logout: vi.fn() };

function destinationOf(id: string) {
  const command = buildStaticCommands(deps).find((entry) => entry.id === id);
  const navigate = vi.fn();
  void command?.perform({ navigate, close: vi.fn() });
  return navigate.mock.calls[0]?.[0];
}

describe("settings commands", () => {
  it("offers no team, members or roles commands while that feature is off", () => {
    const commands = buildStaticCommands(deps);
    expect(destinationOf("settings-team")).toBeUndefined();
    for (const command of commands) {
      const navigate = vi.fn();
      void command.perform({ navigate, close: vi.fn() });
      expect(navigate.mock.calls[0]?.[0] ?? "").not.toMatch(/settings\/(team|roles)$/);
    }
  });

  it("reaches every settings menu page from the palette, without duplicate ids", () => {
    const commands = buildStaticCommands(deps);
    const destinations = new Set<string>();
    for (const command of commands.filter((entry) => entry.category === "settings")) {
      const navigate = vi.fn();
      void command.perform({ navigate, close: vi.fn() });
      if (navigate.mock.calls[0]) destinations.add(navigate.mock.calls[0][0]);
    }
    for (const item of SETTINGS_NAV.flatMap((group) => group.items)) expect(destinations).toContain(item.to);
    const ids = commands.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(commands.some((command) => command.id === "settings-page-preferences")).toBe(false);
  });
});
