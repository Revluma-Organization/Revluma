import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const sessionMock = vi.hoisted(() => ({ clearAuthStorage: vi.fn(), broadcastLogout: vi.fn() }));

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
vi.mock("@/lib/auth/session", () => sessionMock);

import { ApiError } from "@/lib/api";
import SecureAccount from "./SecureAccount";

const TOKEN = "A".repeat(43);
const signIn = { device: "Safari on iOS", deviceType: "mobile", location: "Abuja, Nigeria", ipAddress: "41.58.2.2", authMethod: "google", at: "2026-11-29T22:30:41.036Z", stillSignedIn: true };

function openLink(hash: string) {
  window.history.replaceState(null, "", `/dashboard/secure-account${hash}`);
}

describe("SecureAccount (This wasn't me)", () => {
  beforeEach(() => {
    sessionStorage.clear();
    apiMock.post.mockImplementation(async (path: string) => {
      if (path === "/auth/security/secure-account/inspect") return { data: { data: { email: "am***@example.test", signIn } } };
      if (path === "/auth/security/secure-account") return { data: { data: { email: "am***@example.test", revokedSessions: 3, resetUrl: `${window.location.origin}/auth/forgottenpassword.html?email=amina%40example.test` } } };
      throw new Error(path);
    });
  });
  afterEach(() => vi.clearAllMocks());

  it("strips the token from the address bar and only inspects on load", async () => {
    openLink(`#token=${TOKEN}`);
    render(<SecureAccount />);
    expect(window.location.hash).toBe("");
    expect(window.location.pathname).toBe("/dashboard/secure-account");
    const review = await screen.findByTestId("secure-account-review");
    expect(review).toHaveTextContent("Was this you?");
    expect(review).toHaveTextContent("Safari on iOS");
    expect(review).toHaveTextContent("41.58.2.2");
    expect(review).toHaveTextContent("am***@example.test");
    expect(apiMock.post).toHaveBeenCalledTimes(1);
    expect(apiMock.post).toHaveBeenCalledWith("/auth/security/secure-account/inspect", { token: TOKEN }, { skipAuthRedirect: true });
    expect(document.querySelector('meta[name="referrer"]')?.getAttribute("content")).toBe("no-referrer");
  });

  it("secures the account only when the button is pressed, signs this browser out and offers a reset", async () => {
    openLink(`#token=${TOKEN}`);
    render(<SecureAccount />);
    fireEvent.click(await screen.findByTestId("secure-account-confirm"));
    const done = await screen.findByTestId("secure-account-done");
    expect(apiMock.post).toHaveBeenLastCalledWith("/auth/security/secure-account", { token: TOKEN }, { skipAuthRedirect: true });
    expect(done).toHaveTextContent("We signed out 3 sessions");
    expect(screen.getByTestId("secure-account-reset")).toHaveAttribute("href", "/auth/forgottenpassword.html?email=amina%40example.test");
    expect(sessionMock.clearAuthStorage).toHaveBeenCalled();
    expect(sessionMock.broadcastLogout).toHaveBeenCalled();
    expect(sessionStorage.getItem("revluma_secure_account_token")).toBeNull();
  });

  it("never follows a reset link to another site", async () => {
    apiMock.post.mockImplementation(async (path: string) => (path.endsWith("/inspect")
      ? { data: { data: { email: "x", signIn } } }
      : { data: { data: { revokedSessions: 1, resetUrl: "https://evil.example/reset" } } }));
    openLink(`#token=${TOKEN}`);
    render(<SecureAccount />);
    fireEvent.click(await screen.findByTestId("secure-account-confirm"));
    expect(await screen.findByTestId("secure-account-reset")).toHaveAttribute("href", "/auth/forgottenpassword.html");
  });

  it("survives a reload after the fragment was stripped", async () => {
    sessionStorage.setItem("revluma_secure_account_token", TOKEN);
    openLink("");
    render(<SecureAccount />);
    expect(await screen.findByTestId("secure-account-review")).toBeInTheDocument();
  });

  it("explains used, expired and missing links", async () => {
    apiMock.post.mockRejectedValueOnce(new ApiError(410, "used", { code: "LINK_USED" }));
    openLink(`#token=${TOKEN}`);
    const { unmount } = render(<SecureAccount />);
    expect(await screen.findByText("This link was already used")).toBeInTheDocument();
    unmount();

    apiMock.post.mockRejectedValueOnce(new ApiError(410, "expired", { code: "LINK_EXPIRED" }));
    openLink(`#token=${TOKEN}`);
    const second = render(<SecureAccount />);
    expect(await screen.findByText("This link has expired")).toBeInTheDocument();
    second.unmount();

    sessionStorage.clear();
    openLink("");
    render(<SecureAccount />);
    expect(screen.getByText("Open the link from your email")).toBeInTheDocument();
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledTimes(2));
  });

  it("changes nothing when the sign-in was the account holder", async () => {
    openLink(`#token=${TOKEN}`);
    render(<SecureAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Yes, it was me" }));
    expect(screen.getByText("Thanks for confirming")).toBeInTheDocument();
    expect(apiMock.post).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem("revluma_secure_account_token")).toBeNull();
  });
});
