import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelpPanel, SUPPORT_EMAIL } from "./HelpPanel";
import { useUI } from "@/store/ui";

function renderPanel(route = "/dashboard/overview") {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <HelpPanel />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  useUI.setState({ helpOpen: false, tourOpen: false, cmdOpen: false });
});

describe("Help drawer", () => {
  it("stays closed until it is asked for", () => {
    renderPanel();
    expect(screen.queryByRole("dialog", { name: /help & support/i })).not.toBeInTheDocument();
  });

  it("opens from shared UI state and closes with Escape", () => {
    useUI.setState({ helpOpen: true });
    renderPanel();
    expect(screen.getByRole("dialog", { name: /help & support/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(useUI.getState().helpOpen).toBe(false);
  });

  it("launches the same product tour the Topbar uses", () => {
    useUI.setState({ helpOpen: true });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /take the product tour/i }));
    expect(useUI.getState().tourOpen).toBe(true);
    // The drawer steps out of the way so the tour spotlight is visible.
    expect(useUI.getState().helpOpen).toBe(false);
  });

  it("opens the command palette from the drawer", () => {
    useUI.setState({ helpOpen: true });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /search everything/i }));
    expect(useUI.getState().cmdOpen).toBe(true);
    expect(useUI.getState().helpOpen).toBe(false);
  });

  it("links docs that actually exist and a mailto that reaches a human", () => {
    useUI.setState({ helpOpen: true });
    renderPanel();
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"));
    const external = links.filter((link) => link.href.startsWith("http"));
    expect(external.length).toBeGreaterThan(0);
    for (const link of external) {
      // No /docs or /support 404s: every guide is an anchor on a live page.
      expect(link.href).toMatch(/^https:\/\/getrevluma\.com\/(#|pages\/)/);
    }
    const mail = links.find((link) => link.href.startsWith("mailto:"));
    expect(mail?.href).toContain(SUPPORT_EMAIL);
    expect(screen.getByRole("link", { name: new RegExp(SUPPORT_EMAIL) })).toBeInTheDocument();
  });

  it("moves focus into the drawer and closes on the backdrop", () => {
    useUI.setState({ helpOpen: true });
    renderPanel();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /close help/i }));
    const backdrop = document.querySelector('[aria-hidden="true"].fixed.inset-0') as HTMLElement;
    fireEvent.click(backdrop);
    expect(useUI.getState().helpOpen).toBe(false);
  });
});
