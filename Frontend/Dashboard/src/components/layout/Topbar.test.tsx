import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { useThemeStore } from "@/store/themeStore";
import { Topbar } from "./Topbar";
import { useUI } from "@/store/ui";

vi.mock("../WorkspaceSelection", () => ({ WorkspaceSelection: () => null }));

function renderTopbar(theme: "light" | "dark") {
  vi.spyOn(api, "get").mockResolvedValue({ ok: true, status: 200, data: { data: { count: 0 } } } as never);
  useThemeStore.setState({ theme, preference: theme });
  render(<MemoryRouter><Topbar section="Overview" lightWorkspace /></MemoryRouter>);
  return document.querySelector("header")!.className;
}

// The Command Center used to force a white top bar even in dark mode. Dark
// mode now applies to every dashboard screen, so the light skin is light-only.
describe("Topbar theme", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("uses the light Command Center skin in light mode", () => {
    const header = renderTopbar("light");
    expect(header).toContain("bg-white");
  });

  it("follows the shared dark tokens in dark mode, even on the Command Center", () => {
    const header = renderTopbar("dark");
    expect(header).not.toContain("bg-white");
    expect(header).toContain("bg-bg");
  });

  it("renders a custom breadcrumb trail with the last crumb as the current page", () => {
    vi.spyOn(api, "get").mockResolvedValue({ ok: true, status: 200, data: { data: { count: 0 } } } as never);
    render(<MemoryRouter><Topbar crumbs={[{ label: "Dashboard", to: "/dashboard/overview" }, { label: "Settings", to: "/dashboard/settings" }, { label: "Profile" }]} /></MemoryRouter>);
    const trail = document.querySelector('nav[aria-label="Breadcrumb"]')!;
    expect(trail.querySelector('a[href="/dashboard/settings"]')).toHaveTextContent("Settings");
    expect(trail.querySelector('[aria-current="page"]')).toHaveTextContent("Profile");
  });

  it("wires the help button to the help drawer instead of a dead control", () => {
    useUI.setState({ helpOpen: false });
    vi.spyOn(api, "get").mockResolvedValue({ ok: true, status: 200, data: { data: { count: 0 } } } as never);
    render(<MemoryRouter><Topbar section="Overview" /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(useUI.getState().helpOpen).toBe(true);
    useUI.setState({ helpOpen: false });
  });
});
