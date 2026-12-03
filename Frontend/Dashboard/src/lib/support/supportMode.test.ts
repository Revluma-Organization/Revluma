/* @vitest-environment jsdom */
// Revluma support views in the dashboard: the link's token is adopted and
// hidden, the tab reads as the merchant, nothing can be changed, and the
// team member's own Revluma sign-in in the same browser is never touched.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/queryClient", () => ({ queryClient: { clear: vi.fn() } }));

import {
  SUPPORT_AUTH_KEY,
  SUPPORT_ENDED_EVENT,
  SUPPORT_SESSION_KEY,
  bootSupportMode,
  endSupportSession,
  getSupportSession,
  isSupportTab,
  parseSupportToken,
  resetSupportModeForTests,
} from "./supportMode";
import { broadcastLogout, clearAuthStorage, getAccessToken, redirectToLogin } from "@/lib/auth/session";
import { api, startSessionKeepAlive } from "@/lib/api";
import {
  normalizePath,
  pendingActivityForTests,
  recordApiAction,
  reportApiFailure,
  resetActivityForTests,
  setActivityEnabledForTests,
  trackPageView,
} from "@/lib/telemetry/activity";

const b64url = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const token = (claims: Record<string, unknown>) => `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(claims)}.c2lnbmF0dXJl`;
const inMinutes = (m: number) => Math.floor(Date.now() / 1000) + m * 60;
const SUPPORT_CLAIMS = {
  type: "support",
  sub: "33333333-3333-4333-8333-333333333333",
  tenantId: "11111111-1111-4111-8111-111111111111",
  sid: "99999999-9999-4999-8999-999999999999",
  email: "info@matsilver.test",
  actor: "Splendor",
};
const OWN_SESSION = JSON.stringify({ state: { accessToken: "own.access.token", csrfToken: "own.access.token", user: { id: "me" } } });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function openLink(claims: Record<string, unknown> = { ...SUPPORT_CLAIMS, exp: inMinutes(60) }) {
  const t = token(claims);
  window.history.replaceState(null, "", `/dashboard/overview#rv_support=${t}`);
  return { token: t, session: bootSupportMode() };
}

describe("support view", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetSupportModeForTests();
    vi.restoreAllMocks();
    localStorage.setItem("rv-auth", OWN_SESSION);
  });
  afterEach(() => {
    resetSupportModeForTests();
    window.history.replaceState(null, "", "/");
  });

  it("adopts the token from the link and removes it from the address bar", () => {
    const { token: t, session } = openLink();
    expect(session?.actor).toBe("Splendor");
    expect(session?.organizationId).toBe(SUPPORT_CLAIMS.tenantId);
    expect(window.location.hash).toBe("");
    expect(window.location.pathname).toBe("/dashboard/overview");
    expect(JSON.parse(sessionStorage.getItem(SUPPORT_SESSION_KEY) || "{}").token).toBe(t);
    const seeded = JSON.parse(sessionStorage.getItem(SUPPORT_AUTH_KEY) || "{}").state;
    expect(seeded.csrfToken).toBe(t);
    expect(seeded.user.tenant_id).toBe(SUPPORT_CLAIMS.tenantId);
    // Kept in this tab only, never next to the person's own sign-in.
    expect(localStorage.getItem("rv-auth")).toBe(OWN_SESSION);
    expect(Object.keys(localStorage)).not.toContain(SUPPORT_SESSION_KEY);
  });

  it("ignores links that are not live support tokens", () => {
    expect(parseSupportToken(token({ ...SUPPORT_CLAIMS, exp: inMinutes(-1) }))).toBeNull();
    expect(parseSupportToken(token({ ...SUPPORT_CLAIMS, type: "access", exp: inMinutes(60) }))).toBeNull();
    expect(parseSupportToken(token({ ...SUPPORT_CLAIMS, sid: undefined, exp: inMinutes(60) }))).toBeNull();
    expect(parseSupportToken("not-a-jwt")).toBeNull();
    const { session } = openLink({ ...SUPPORT_CLAIMS, type: "access", exp: inMinutes(60) });
    expect(session).toBeNull();
    expect(isSupportTab()).toBe(false);
    expect(getAccessToken()).toBe("own.access.token");
  });

  it("survives a reload of the same tab", () => {
    const { token: t } = openLink();
    resetSupportModeForTests();
    sessionStorage.setItem(SUPPORT_SESSION_KEY, JSON.stringify({ token: t }));
    window.history.replaceState(null, "", "/dashboard/findings");
    expect(bootSupportMode()?.token).toBe(t);
  });

  it("reads as the merchant and never touches the person's own sign-in", () => {
    const { token: t } = openLink();
    expect(getAccessToken()).toBe(t);
    clearAuthStorage();
    expect(localStorage.getItem("rv-auth")).toBe(OWN_SESSION);
    expect(isSupportTab()).toBe(true);
    expect(getSupportSession()).toBeNull();
    // After the view ends this tab still never broadcasts or redirects.
    const post = vi.fn();
    vi.stubGlobal("BroadcastChannel", class { postMessage = post; addEventListener() {} removeEventListener() {} });
    broadcastLogout();
    expect(post).not.toHaveBeenCalled();
    const before = window.location.href;
    redirectToLogin();
    expect(window.location.href).toBe(before);
    vi.unstubAllGlobals();
  });

  it("blocks every change before it is sent, and never refreshes", async () => {
    openLink();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ success: true }));
    for (const call of [
      () => api.post("/rev/findings/abc/acknowledge", {}),
      () => api.put("/settings/branding", {}),
      () => api.patch("/workspace", {}),
      () => api.delete("/auth/sessions/1"),
    ]) {
      await expect(call()).rejects.toMatchObject({ status: 403 });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(startSessionKeepAlive()).toBeTypeOf("function");
  });

  it("sends reads with the support token only, without the person's cookies", async () => {
    const { token: t } = openLink({ ...SUPPORT_CLAIMS, exp: inMinutes(0.5) });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ success: true, data: [] }));
    await api.get("/rev/findings");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/rev/findings");
    expect(String(url)).not.toContain("/auth/refresh");
    expect((init as RequestInit).credentials).toBe("omit");
    expect(((init as RequestInit).headers as Record<string, string>).Authorization).toBe(`Bearer ${t}`);
  });

  it("ends the view on 401 without signing anyone out", async () => {
    openLink();
    const ended = vi.fn();
    window.addEventListener(SUPPORT_ENDED_EVENT, ended);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ code: "SUPPORT_SESSION_ENDED" }, 401));
    await expect(api.get("/rev/findings")).rejects.toMatchObject({ status: 401 });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("rv-auth")).toBe(OWN_SESSION);
    window.removeEventListener(SUPPORT_ENDED_EVENT, ended);
  });

  it("ends when its time is up", () => {
    vi.useFakeTimers();
    openLink({ ...SUPPORT_CLAIMS, exp: inMinutes(5) });
    expect(getSupportSession()).not.toBeNull();
    vi.advanceTimersByTime(6 * 60_000);
    expect(getSupportSession()).toBeNull();
    expect(isSupportTab()).toBe(true);
    vi.useRealTimers();
  });

  it("End view only closes this view", () => {
    openLink();
    endSupportSession("ended");
    expect(sessionStorage.getItem(SUPPORT_SESSION_KEY)).toBeNull();
    expect(sessionStorage.getItem(SUPPORT_AUTH_KEY)).toBeNull();
    expect(localStorage.getItem("rv-auth")).toBe(OWN_SESSION);
  });
});

describe("activity reporting", () => {
  beforeEach(() => {
    sessionStorage.clear();
    resetSupportModeForTests();
    resetActivityForTests();
    setActivityEnabledForTests(true);
  });
  afterEach(() => {
    setActivityEnabledForTests(false);
    resetActivityForTests();
  });

  it("keeps routes and drops ids, query strings and shop names", () => {
    expect(normalizePath("/dashboard/findings/0f8fad5b-d9cb-469f-a165-70867728950e?token=abc#x")).toBe("/dashboard/findings/:id");
    expect(normalizePath("https://api.test/api/v1/stores/12345/integration-state?x=1")).toBe("/api/v1/stores/:id/integration-state");
    expect(normalizePath("/shopify/matsilver-se.myshopify.com")).toBe("/shopify/:id");
    expect(normalizePath("/invite/a@b.co")).toBe("/invite/:id");
  });

  it("records page views, changes and failures with no payloads", () => {
    trackPageView("/dashboard/findings/0f8fad5b-d9cb-469f-a165-70867728950e");
    recordApiAction("POST", "/rev/findings/0f8fad5b-d9cb-469f-a165-70867728950e/acknowledge?note=secret");
    reportApiFailure({ method: "GET", path: "/rev/findings?x=1", status: 500, requestId: "req-1", message: "Failed" });
    reportApiFailure({ method: "GET", path: "/rev/findings?x=2", status: 500, requestId: "req-2", message: "Failed" });
    reportApiFailure({ method: "GET", path: "/auth/me", status: 401 });
    recordApiAction("POST", "/activity");
    const events = pendingActivityForTests();
    expect(events.map((e) => e.kind)).toEqual(["page_view", "action", "api_error"]);
    expect(events[0].path).toBe("/dashboard/findings/:id");
    expect(events[1].name).toBe("post:/rev/findings/:id/acknowledge");
    expect(JSON.stringify(events)).not.toContain("secret");
    expect(events[2].detail).toMatchObject({ route: "/rev/findings", status: 500, request_id: "req-1" });
  });

  it("never reports from a support view", () => {
    const t = token({ ...SUPPORT_CLAIMS, exp: inMinutes(60) });
    window.history.replaceState(null, "", `/dashboard/overview#rv_support=${t}`);
    bootSupportMode();
    trackPageView("/dashboard/overview");
    recordApiAction("POST", "/rev/findings/1/acknowledge");
    expect(pendingActivityForTests()).toEqual([]);
  });
});
