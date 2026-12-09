import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { useUI } from "@/store/ui";

vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { full_name: "Test Merchant", email: "merchant@example.com", role: "owner", profile_picture_url: null }, logout: vi.fn() }) }));
const renderSidebar = (route = "/dashboard/overview") => render(<MemoryRouter initialEntries={[route]}><Sidebar /></MemoryRouter>);

afterEach(() => {
  cleanup();
  useUI.setState({ sidebarCollapsed: false, mobileSidebarOpen: false });
  window.innerWidth = 1280;
});

// Active nav items wear the Revluma blue pill (bg-[#2B13CF]) in both themes.
const isActive = (element: HTMLElement) => element.className.split(/\s+/).includes("bg-[#2B13CF]");

describe("Landing-language sidebar and responsive navigation", () => {
  it("uses the landing/auth canvas: warm light surface, pure black in dark mode", () => {
    renderSidebar();
    const aside = document.querySelector("aside")?.className ?? "";
    expect(aside).toContain("bg-[#FBFAF8]");
    expect(aside).toContain("dark:bg-black");
    expect(aside).not.toContain("dark:bg-[#0C0A1D]");
  });
  it("shows the Revluma mark and wordmark without a pill behind them", () => {
    renderSidebar();
    const wordmark = screen.getByText("Revluma");
    expect(wordmark.parentElement?.className).not.toContain("bg-[#1C1C1C]");
    expect(wordmark.parentElement?.className).not.toContain("rounded-full");
  });
  it("marks the current page with a blue pill, never black or white", () => {
    renderSidebar();
    const current = screen.getByRole("link", { name: "Command Center" }).className;
    expect(current).toContain("bg-[#2B13CF]");
    expect(current).not.toMatch(/(^|\s)(dark:)?bg-(white|\[#0C0A1D\]|black)(\s|$)/);
  });
  it("gives Today's Brief and Store Performance their own sidebar destinations", () => {
    renderSidebar();
    // They were bands inside the Command Center and now stand alone, so they
    // have to be reachable without going through the overview first.
    expect(screen.getByRole("link", { name: "Today's Brief" })).toHaveAttribute(
      "href",
      "/dashboard/brief",
    );
    expect(screen.getByRole("link", { name: "Store Performance" })).toHaveAttribute(
      "href",
      "/dashboard/performance",
    );
  });
  it("lights a moved screen's own entry, not Command Center, when you are on it", () => {
    renderSidebar("/dashboard/brief");
    expect(isActive(screen.getByRole("link", { name: "Today's Brief" }))).toBe(true);
    expect(isActive(screen.getByRole("link", { name: "Command Center" }))).toBe(false);

    cleanup();
    renderSidebar("/dashboard/performance");
    expect(isActive(screen.getByRole("link", { name: "Store Performance" }))).toBe(true);
    expect(isActive(screen.getByRole("link", { name: "Command Center" }))).toBe(false);
  });
  it("preserves all MVP navigation destinations", () => {
    renderSidebar();
    for (const [name, href] of [
      ["Command Center", "/dashboard/overview"],
      ["Today's Brief", "/dashboard/brief"],
      ["Store Performance", "/dashboard/performance"],
      ["True Net Profit", "/dashboard/net-profit"],
      ["Rev Intell", "/dashboard/rev-intell"],
      ["Watchdog & Fixes", "/dashboard/watchdog"],
      ["Cart Recovery", "/dashboard/cart-recovery"],
      ["Customers", "/dashboard/customers"],
      ["Integrations", "/dashboard/integrations"],
    ] as const) {
      expect(screen.getByRole("link", { name: new RegExp(name) })).toHaveAttribute("href", href);
    }
  });
  it("does not offer Signals as a destination", () => {
    renderSidebar();
    // Signals used to be a Command Center deep link (?section=signals). The band
    // it pointed at was removed, so the entry would scroll nowhere. Like
    // Priorities, it is part of the Command Center rather than a place you go.
    expect(screen.queryByRole("link", { name: "Signals" })).not.toBeInTheDocument();
    // The rail still names the Command Center itself.
    expect(screen.getByRole("link", { name: "Command Center" })).toBeInTheDocument();
  });
  it("does not offer Priorities as a destination of its own", () => {
    renderSidebar();
    // Priorities is the priority queue inside the Command Center, not a place
    // you navigate to. A second sidebar entry for it duplicated the page and
    // made the rail read as two destinations that were the same screen.
    expect(screen.queryByRole("link", { name: "Priorities" })).not.toBeInTheDocument();
  });
  it("lights exactly one overview view active for each deep-link state", () => {
    // With Priorities and Signals both gone from the rail, every overview view
    // belongs to the Command Center, so exactly one link is current in each
    // state — including a stale ?section=signals bookmark.
    for (const route of [
      "/dashboard/overview?section=priority",
      "/dashboard/overview?section=signals",
    ]) {
      const view = renderSidebar(route);
      expect(isActive(screen.getByRole("link", { name: "Command Center" }))).toBe(true);
      expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
      view.unmount();
    }
  });
  it("treats a finding deep link as the Command Center, where findings live", () => {
    renderSidebar("/dashboard/overview?finding=3ed79446-cb6d-4a1c-b174-9ec1ab91fe15");
    expect(isActive(screen.getByRole("link", { name: "Command Center" }))).toBe(true);
  });
  it("keeps Command Center active for non-nav overview sections", () => {
    renderSidebar("/dashboard/overview?section=activity");
    expect(isActive(screen.getByRole("link", { name: "Command Center" }))).toBe(true);
    expect(screen.queryByRole("link", { name: "Signals" })).not.toBeInTheDocument();
  });
  it("announces a single current page across overview deep links", () => {
    const plain = renderSidebar("/dashboard/overview");
    expect(plain.container.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Command Center" })).toHaveAttribute("aria-current", "page");
    plain.unmount();
    renderSidebar("/dashboard/overview?section=signals");
    // A retained ?section=signals bookmark still resolves to Command Center, and
    // still announces exactly one current page.
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Command Center" })).toHaveAttribute("aria-current", "page");
  });
  it("communicates the active route with text and an active surface", () => {
    renderSidebar();
    expect(isActive(screen.getByRole("link", { name: "Command Center" }))).toBe(true);
  });
  it("uses consistent 44px navigation touch targets", () => {
    renderSidebar();
    for (const link of screen.getAllByRole("link")) expect(link.className).toContain("min-h-11");
  });
  it("provides visible keyboard-focus tokens", () => {
    renderSidebar();
    expect(screen.getByRole("link", { name: "Command Center" }).className).toContain("focus-visible:ring-2");
  });
  it("opens mobile navigation without horizontal page content", () => {
    window.innerWidth = 375;
    useUI.setState({ mobileSidebarOpen: true });
    renderSidebar();
    expect(document.querySelector("aside")?.className).toContain("translate-x-0");
    expect(document.querySelector("aside")?.className).toContain("w-[min(84vw,280px)]");
  });
  it("closes mobile navigation through the backdrop", () => {
    useUI.setState({ mobileSidebarOpen: true });
    const { container } = renderSidebar();
    fireEvent.click(container.querySelector("div.fixed[aria-hidden]")!);
    expect(useUI.getState().mobileSidebarOpen).toBe(false);
  });
  it("collapses desktop navigation while retaining accessible icon titles", () => {
    useUI.setState({ sidebarCollapsed: true });
    renderSidebar();
    expect(screen.getByTitle("Command Center")).toBeInTheDocument();
    expect(document.querySelector("aside")?.className).toContain("md:w-[var(--sidebar-w-collapsed)]");
  });
  it("supports Escape for mobile navigation and account menu", () => {
    useUI.setState({ mobileSidebarOpen: true });
    renderSidebar();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useUI.getState().mobileSidebarOpen).toBe(false);
  });
  it("account control has an accessible expanded state", () => {
    renderSidebar();
    const account = screen.getByRole("button", { name: "Open account menu" });
    expect(account).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(account);
    expect(account).toHaveAttribute("aria-expanded", "true");
  });
  it("account menu keeps settings, billing and logout, with no team entry", () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    expect(screen.getByRole("menuitem", { name: "Account settings" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Billing & plans" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /team/i })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeInTheDocument();
  });
  it("opens the real help drawer from the account menu", () => {
    useUI.setState({ helpOpen: false });
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Help & support" }));
    // The drawer is mounted by DashboardLayout; the sidebar's job is to ask for
    // it and close the menu, never to leave the click doing nothing.
    expect(useUI.getState().helpOpen).toBe(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    useUI.setState({ helpOpen: false });
  });
  it("only lists destinations that render a real page", () => {
    renderSidebar();
    // Campaigns, Analytics and Beta Features were placeholder cards behind an
    // alert(); Payout Reports needs Shopify Payments scopes the OAuth request
    // strips. None of them may appear as a promise in the rail.
    for (const name of ["Campaigns", "Analytics", "Beta Features", "Payout Reports"]) {
      expect(screen.queryByRole("link", { name: new RegExp(name) })).not.toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "Customers" })).toHaveAttribute("href", "/dashboard/customers");
  });
  it("theme control describes the action instead of an unlabelled icon", () => {
    renderSidebar();
    expect(screen.getByRole("switch", { name: /Use .* workspace theme/ })).toBeInTheDocument();
  });
  it("brand imagery does not add redundant screen-reader text", () => {
    renderSidebar();
    expect(document.querySelector('img[alt="Revluma"]')).not.toBeInTheDocument();
  });
  it("sidebar motion is reduced when the merchant requests it", () => {
    renderSidebar();
    expect(document.querySelector("aside")?.className).toContain("motion-reduce:transition-none");
  });
});

describe("Settings mode (one sidebar, never two)", () => {
  afterEach(() => window.sessionStorage.clear());

  it("swaps the workspace links for the settings menu in the same rail", () => {
    renderSidebar("/dashboard/settings/profile");
    expect(screen.queryByRole("link", { name: "Command Center" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Workspace" })).not.toBeInTheDocument();
    const settings = screen.getByRole("navigation", { name: "Settings" });
    expect(settings).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    const profile = screen.getByRole("link", { name: "Profile" });
    expect(profile).toHaveAttribute("aria-current", "page");
    expect(isActive(profile)).toBe(true);
    // Brand and account card stay put so the frame doesn't jump.
    expect(screen.getByText("Revluma")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open account menu" })).toBeInTheDocument();
  });

  it("returns to the last app page, remembered while browsing the app", () => {
    const app = renderSidebar("/dashboard/rev-intell?c=7");
    app.unmount();
    renderSidebar("/dashboard/settings/branding");
    expect(screen.getByRole("link", { name: "Back to dashboard" })).toHaveAttribute("href", "/dashboard/rev-intell?c=7");
    expect(screen.getByRole("link", { name: "Branding" })).toHaveAttribute("aria-current", "page");
  });

  it("falls back to Overview when there is no remembered page", () => {
    renderSidebar("/dashboard/settings/profile");
    expect(screen.getByRole("link", { name: "Back to dashboard" })).toHaveAttribute("href", "/dashboard/overview");
  });

  it("stays expanded even when the user collapsed the app sidebar", () => {
    useUI.setState({ sidebarCollapsed: true });
    renderSidebar("/dashboard/settings/profile");
    const aside = document.querySelector("aside")!.className;
    expect(aside).toContain("md:w-[var(--sidebar-w)]");
    expect(aside).not.toContain("md:w-[var(--sidebar-w-collapsed)]");
    expect(screen.queryByRole("button", { name: "Collapse sidebar" })?.className).toContain("md:hidden");
  });

  it("lights Billing for every billing tab page", () => {
    renderSidebar("/dashboard/settings/invoice-history");
    expect(screen.getByRole("link", { name: "Billing" })).toHaveAttribute("aria-current", "page");
  });

  it("filters settings, shows an empty state, and clears with Escape", () => {
    renderSidebar("/dashboard/settings/profile");
    const search = screen.getByRole("searchbox", { name: "Search settings" });
    fireEvent.change(search, { target: { value: "invoice" } });
    expect(screen.getByRole("link", { name: "Billing" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Profile" })).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: "nothing-here" } });
    expect(screen.getByRole("status")).toHaveTextContent("No settings match");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(screen.getByRole("link", { name: "Profile" })).toBeInTheDocument();
  });

  it("leaves placeholder pages out of the menu", () => {
    renderSidebar("/dashboard/settings/profile");
    for (const name of ["API Keys", "Webhooks", "Audit Log", "SMS", "AI Settings"]) {
      expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
    }
  });
});
