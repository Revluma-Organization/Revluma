import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describeEvent, formatRelative, maskIp, type SecurityEvent } from "@/lib/sessionSecurity";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const toastMock = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }));

vi.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    body: unknown;
    constructor(status: number, message: string, body?: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
  }
  return { api: apiMock, ApiError };
});
vi.mock("sonner", () => ({ toast: toastMock }));

import { ApiError } from "@/lib/api";
import ActiveSessions from "./ActiveSessions";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    current: true,
    device: { label: "Chrome on Windows", browser: "Chrome", browserVersion: "157", os: "Windows", osVersion: null, type: "desktop" },
    location: { label: "Lagos, Nigeria", city: "Lagos", region: "Lagos", country: "Nigeria", countryCode: "NG" },
    ipAddress: "105.112.122.221",
    signInIpAddress: "105.112.122.221",
    authMethod: "password",
    mfaVerified: false,
    userAgent: "Mozilla/5.0",
    createdAt: iso(3 * 86400000),
    lastActiveAt: iso(10_000),
    expiresAt: new Date(NOW + 27 * 86400000).toISOString(),
    idleExpiresAt: new Date(NOW + 7 * 86400000).toISOString(),
    ...overrides,
  };
}

const phone = session({
  id: "22222222-2222-4222-8222-222222222222",
  current: false,
  device: { label: "Safari on iOS", browser: "Safari", browserVersion: "18", os: "iOS", osVersion: "18.1", type: "mobile" },
  location: { label: "Abuja, Nigeria", city: "Abuja", region: null, country: "Nigeria", countryCode: "NG" },
  ipAddress: "41.58.2.2",
  authMethod: "google",
  mfaVerified: true,
  lastActiveAt: iso(5 * 3600000),
});

const event = (type: string, metadata: SecurityEvent["metadata"] = {}): SecurityEvent => ({
  id: `${type}-1`, type, createdAt: iso(3600000), sessionId: null,
  device: { label: "Chrome on Windows", type: "desktop" }, location: "Lagos, Nigeria", ipAddress: "105.112.122.221", metadata,
});

function mockApi({ sessions = [session(), phone], events = [event("sign_in", { newDevice: true, method: "google" })] } = {}) {
  apiMock.get.mockImplementation(async (path: string) => {
    if (path === "/auth/sessions") {
      return { data: { data: { sessions, currentSessionId: sessions.find((s) => s.current)?.id ?? null, policy: { absoluteLifetimeDays: 30, idleTimeoutDays: 7, maxSessions: 25 } } } };
    }
    if (path === "/auth/security/activity") return { data: { data: { events, nextCursor: null } } };
    throw new Error(`unexpected ${path}`);
  });
}

function renderPage() {
  return render(<MemoryRouter><ActiveSessions /></MemoryRouter>);
}

describe("session formatting", () => {
  it("masks IP addresses in lists", () => {
    expect(maskIp("105.112.122.221")).toBe("105.112.•••.•••");
    expect(maskIp("::ffff:10.1.2.3")).toBe("10.1.•••.•••");
    expect(maskIp("2001:db8:85a3::8a2e:370:7334")).toBe("2001:db8:•••");
    expect(maskIp(null)).toBeNull();
  });

  it("shows relative times instead of raw timestamps", () => {
    expect(formatRelative(iso(10_000), NOW)).toBe("Just now");
    expect(formatRelative(iso(5 * 60_000), NOW)).toMatch(/5 minutes ago/i);
    expect(formatRelative(iso(3 * 86400000), NOW)).toMatch(/3 days ago/i);
    expect(formatRelative("not a date", NOW)).toBe("Unknown");
  });

  it("describes audit events in plain language", () => {
    expect(describeEvent(event("sign_in", { newDevice: true, method: "google" }))).toEqual({ title: "Signed in from a new device with Google", tone: "warning" });
    expect(describeEvent(event("sessions_revoked", { count: 3 })).title).toBe("Signed out 3 other sessions");
    expect(describeEvent(event("session_revoked", { targetDevice: "Safari on iOS" })).title).toBe("Signed out Safari on iOS");
    expect(describeEvent(event("refresh_token_reuse")).tone).toBe("danger");
    expect(describeEvent(event("something_new")).title).toBe("Security event");
  });
});

describe("ActiveSessions", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    mockApi();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("shows readable devices, approximate locations and masked IPs, never raw user agents or ISO dates", async () => {
    const { container } = renderPage();
    expect(screen.getByLabelText("Loading sessions")).toHaveAttribute("aria-busy", "true");
    const current = await screen.findByTestId("session-current");
    expect(within(current).getByText("Chrome on Windows")).toBeInTheDocument();
    expect(within(current).getByText("This device")).toBeInTheDocument();
    expect(within(current).getByText("Lagos, Nigeria")).toBeInTheDocument();
    expect(within(current).getByText("105.112.•••.•••")).toBeInTheDocument();
    expect(within(current).getByText("Active now")).toBeInTheDocument();
    expect(screen.getByText("Other sessions (1)")).toBeInTheDocument();
    const other = screen.getByTestId("session-row");
    expect(within(other).getByText("Safari on iOS")).toBeInTheDocument();
    expect(within(other).getByText("2-step")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Mozilla\/5\.0/);
    expect(container.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(container.textContent).not.toContain("105.112.122.221");
    expect(screen.getByTestId("session-policy")).toHaveTextContent("7 days without use");
    expect(apiMock.get).toHaveBeenCalledWith("/auth/sessions", undefined, expect.objectContaining({ signal: expect.anything() }));
  });

  it("reveals full technical details on request", async () => {
    renderPage();
    const other = await screen.findByTestId("session-row");
    const toggle = within(other).getByRole("button", { name: "Details" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const details = within(other).getByTestId("session-details");
    expect(details).toHaveTextContent("41.58.2.2");
    expect(details).toHaveTextContent("Safari 18");
    expect(details).toHaveTextContent("Google, 2-step verified");
  });

  it("confirms before signing a device out, then removes it and says so", async () => {
    apiMock.delete.mockResolvedValue({ data: { success: true } });
    renderPage();
    const other = await screen.findByTestId("session-row");
    fireEvent.click(within(other).getByRole("button", { name: "Sign out Safari on iOS in Abuja, Nigeria" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Sign out Safari on iOS?");
    expect(apiMock.delete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(apiMock.delete).toHaveBeenCalledWith("/auth/sessions/22222222-2222-4222-8222-222222222222"));
    await waitFor(() => expect(screen.queryByTestId("session-row")).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("Signed out Safari on iOS", expect.anything());
    expect(screen.getByTestId("no-other-sessions")).toBeInTheDocument();
  });

  it("signs out every other session after confirmation", async () => {
    apiMock.delete.mockResolvedValue({ data: { success: true, revokedSessions: 1 } });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out all other sessions" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Sign out 1 other session?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out all" }));
    await waitFor(() => expect(apiMock.delete).toHaveBeenCalledWith("/auth/sessions/others"));
    await waitFor(() => expect(screen.getByTestId("no-other-sessions")).toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("Signed out 1 other session", expect.anything());
  });

  it("keeps the dialog open and explains a failure", async () => {
    apiMock.delete.mockRejectedValue(new ApiError(409, "Refresh the page and try again.", { code: "SESSION_UNKNOWN" }));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out all other sessions" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out all" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Refresh the page, then try again.", expect.anything()));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByTestId("session-row")).toBeInTheDocument();
  });

  it("shows an empty state when only this device is signed in", async () => {
    mockApi({ sessions: [session()] });
    renderPage();
    expect(await screen.findByTestId("no-other-sessions")).toHaveTextContent("You're only signed in here");
    expect(screen.queryByRole("button", { name: "Sign out all other sessions" })).not.toBeInTheDocument();
  });

  it("offers a retry when sessions cannot be loaded", async () => {
    apiMock.get.mockRejectedValueOnce(new ApiError(500, "boom"));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We couldn't load your sessions");
    mockApi();
    fireEvent.click(within(alert).getByRole("button", { name: /Try again/ }));
    expect(await screen.findByTestId("session-current")).toBeInTheDocument();
  });

  it("lists recent security activity", async () => {
    renderPage();
    const activity = await screen.findByTestId("security-activity");
    await waitFor(() => expect(within(activity).getAllByTestId("security-event")).toHaveLength(1));
    expect(activity).toHaveTextContent("Signed in from a new device with Google");
    expect(activity).toHaveTextContent("105.112.•••.•••");
  });
});
