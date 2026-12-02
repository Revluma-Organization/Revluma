/* @vitest-environment jsdom */
// iPhone Safari sign-out regression (December 2026): a refresh that could not
// reach the API (phone waking from sleep, timeout, cold start, 5xx, 429) was
// treated as a sign-out. Only a definitive answer from the server may end the
// session; everything else keeps the merchant signed in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/queryClient", () => ({ queryClient: { clear: vi.fn() } }));
vi.mock("@/lib/auth/session", () => ({
  broadcastLogout: vi.fn(),
  clearAuthStorage: vi.fn(),
  redirectToLogin: vi.fn(),
  getRefreshToken: vi.fn(() => null),
  storeRefreshToken: vi.fn(),
  getAccessToken: vi.fn(() => JSON.parse(localStorage.getItem("rv-auth") || "{}").state?.accessToken ?? null),
}));

import { api, startSessionKeepAlive } from "./api";
import { clearAuthStorage, redirectToLogin } from "@/lib/auth/session";

const nowSeconds = () => Math.floor(Date.now() / 1000);
const jwt = (exp: number) => `header.${btoa(JSON.stringify({ exp }))}.signature`;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const storeToken = (token: string) =>
  localStorage.setItem("rv-auth", JSON.stringify({ state: { accessToken: token, csrfToken: token } }));
const storedToken = () => JSON.parse(localStorage.getItem("rv-auth") || "{}").state?.accessToken;
const isRefresh = (input: unknown) => String(input).endsWith("/auth/refresh");

describe("session survives transient refresh failures", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.mocked(clearAuthStorage).mockClear();
    vi.mocked(redirectToLogin).mockClear();
    storeToken(jwt(nowSeconds() - 60));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the merchant signed in when the refresh request never reaches the API (iOS wake)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Load failed"));
    const pending = api.get("/dashboard/kpis");
    const assertion = expect(pending).rejects.toMatchObject({ status: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    // Three bounded attempts, then a retryable error: never a sign-out.
    expect(fetchMock.mock.calls.filter(([input]) => isRefresh(input))).toHaveLength(3);
    expect(clearAuthStorage).not.toHaveBeenCalled();
    expect(redirectToLogin).not.toHaveBeenCalled();
    expect(storedToken()).toBeTruthy();
  });

  it.each([500, 502, 503, 429])("does not sign out when the refresh answers %s", async (status) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ success: false }, status));
    const pending = api.get("/dashboard/kpis");
    const assertion = expect(pending).rejects.toMatchObject({ status: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(clearAuthStorage).not.toHaveBeenCalled();
    expect(redirectToLogin).not.toHaveBeenCalled();
  });

  it("recovers on the next attempt after a dropped refresh and sends the request", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fresh = jwt(nowSeconds() + 900);
    let refreshCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (isRefresh(input)) {
        refreshCalls += 1;
        if (refreshCalls === 1) throw new TypeError("Load failed");
        return json({ success: true, data: { access_token: fresh } });
      }
      return json({ success: true });
    });
    const pending = api.get("/dashboard/kpis");
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(storedToken()).toBe(fresh);
    expect(clearAuthStorage).not.toHaveBeenCalled();
  });

  it("aborts a hanging refresh instead of waiting forever", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const signals: AbortSignal[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal as AbortSignal;
      signals.push(signal);
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    const pending = api.get("/dashboard/kpis");
    const assertion = expect(pending).rejects.toMatchObject({ status: 0 });
    await vi.advanceTimersByTimeAsync(3 * 25_000 + 5_000);
    await assertion;
    expect(signals.length).toBe(3);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(clearAuthStorage).not.toHaveBeenCalled();
  });

  it.each([
    [401, "SESSION_ENDED"],
    [400, "REFRESH_COOKIE_REQUIRED"],
  ])("still signs out when the server confirms the session ended (%s %s)", async (status, code) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ success: false, code }, status));
    await expect(api.get("/dashboard/kpis")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(clearAuthStorage).toHaveBeenCalled();
    expect(redirectToLogin).toHaveBeenCalled();
  });

  it("treats a persistent rotation race as retryable, then adopts the other tab's token", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fromOtherTab = jwt(nowSeconds() + 900);
    let refreshCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (isRefresh(input)) {
        refreshCalls += 1;
        if (refreshCalls === 2) storeToken(fromOtherTab); // The other tab finishes its refresh.
        return json({ success: false, code: "REFRESH_ALREADY_ROTATED" }, 401);
      }
      return json({ success: true });
    });
    const pending = api.get("/dashboard/kpis");
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(clearAuthStorage).not.toHaveBeenCalled();
    expect(storedToken()).toBe(fromOtherTab);
  });

  it("does not sign out when an unexpected 401 cannot be refreshed because the API is unreachable", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    storeToken(jwt(nowSeconds() + 900));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (isRefresh(input)) throw new TypeError("Load failed");
      return json({ success: false }, 401);
    });
    const pending = api.get("/dashboard/kpis");
    const assertion = expect(pending).rejects.toMatchObject({ status: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(clearAuthStorage).not.toHaveBeenCalled();
    expect(redirectToLogin).not.toHaveBeenCalled();
  });
});

describe("proactive keep-alive", () => {
  let stop: (() => void) | undefined;
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.mocked(clearAuthStorage).mockClear();
    vi.mocked(redirectToLogin).mockClear();
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
  });

  it("renews the token shortly before it expires while the tab is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    storeToken(jwt(nowSeconds() + 15 * 60));
    const fresh = jwt(nowSeconds() + 30 * 60);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ success: true, data: { access_token: fresh } }));
    stop = startSessionKeepAlive();
    await vi.advanceTimersByTimeAsync(12 * 60_000);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(storedToken()).toBe(fresh);
  });

  it("renews immediately when a suspended tab becomes visible with an expired token", async () => {
    storeToken(jwt(nowSeconds() + 15 * 60));
    stop = startSessionKeepAlive();
    const fresh = jwt(nowSeconds() + 15 * 60);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ success: true, data: { access_token: fresh } }));
    storeToken(jwt(nowSeconds() - 30)); // Time passed while iOS froze the tab.
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(storedToken()).toBe(fresh));
    expect(clearAuthStorage).not.toHaveBeenCalled();
  });

  it("keeps the session when the wake-up refresh cannot reach the API", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    storeToken(jwt(nowSeconds() - 30));
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Load failed"));
    stop = startSessionKeepAlive();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(clearAuthStorage).not.toHaveBeenCalled();
    expect(redirectToLogin).not.toHaveBeenCalled();
    expect(storedToken()).toBeTruthy();
  });

  it("signs out on wake only when the server says the session ended", async () => {
    storeToken(jwt(nowSeconds() - 30));
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ success: false, code: "SESSION_ENDED" }, 401));
    stop = startSessionKeepAlive();
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(clearAuthStorage).toHaveBeenCalled());
    expect(redirectToLogin).toHaveBeenCalled();
  });

  it("ignores tokens it cannot read", async () => {
    localStorage.setItem("rv-auth", JSON.stringify({ state: { accessToken: "opaque" } }));
    const fetchMock = vi.spyOn(globalThis, "fetch");
    stop = startSessionKeepAlive();
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
