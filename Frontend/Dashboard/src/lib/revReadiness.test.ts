import { afterEach, describe, expect, it, vi } from "vitest";
import api from "@/lib/api";

vi.mock("@/lib/api", () => ({
  default: { get: vi.fn() },
}));

import {
  UNKNOWN_READINESS,
  fetchRevReadiness,
  isColdStart,
  readinessFromResponse,
} from "./revReadiness";

afterEach(() => {
  vi.mocked(api.get).mockReset();
});

const respond = (data: unknown) => vi.mocked(api.get).mockResolvedValue({
  ok: true, status: 200, data: { success: true, data },
} as never);

describe("fetchRevReadiness", () => {
  it("asks the readiness endpoint without probing Python from the browser", async () => {
    respond({ state: "ready", on_demand: true, known_awake: true, last_contact_at: "2026-12-03T10:00:00Z" });
    const readiness = await fetchRevReadiness();
    expect(api.get).toHaveBeenCalledWith("/rev/readiness", undefined, undefined);
    expect(readiness).toEqual({
      state: "ready", onDemand: true, knownAwake: true, lastContactAt: "2026-12-03T10:00:00Z",
    });
  });

  it("maps every server state, and anything unexpected to unknown", () => {
    expect(readinessFromResponse({ state: "sleeping" }).state).toBe("sleeping");
    expect(readinessFromResponse({ state: "waking" }).state).toBe("waking");
    expect(readinessFromResponse({ state: "always_on" }).state).toBe("always_on");
    expect(readinessFromResponse({ state: "melting" }).state).toBe("unknown");
    expect(readinessFromResponse(null).state).toBe("unknown");
    expect(readinessFromResponse("ready").state).toBe("unknown");
  });

  it("never throws: a workspace that cannot tell should behave as it did before", async () => {
    vi.mocked(api.get).mockRejectedValue(new Error("network down"));
    await expect(fetchRevReadiness()).resolves.toEqual(UNKNOWN_READINESS);
  });

  it("treats a non-success envelope as unknown, not as ready", async () => {
    vi.mocked(api.get).mockResolvedValue({ ok: true, status: 200, data: { success: false } } as never);
    expect((await fetchRevReadiness()).state).toBe("unknown");
  });

  it("passes the abort signal through so leaving the page cancels the read", async () => {
    respond({ state: "ready" });
    const controller = new AbortController();
    await fetchRevReadiness(controller.signal);
    expect(vi.mocked(api.get).mock.calls[0][2]).toEqual({ signal: controller.signal });
  });
});

describe("isColdStart", () => {
  it("is true only when opening Rev means a wake is needed or happening", () => {
    expect(isColdStart({ ...UNKNOWN_READINESS, state: "sleeping" })).toBe(true);
    expect(isColdStart({ ...UNKNOWN_READINESS, state: "waking" })).toBe(true);
    expect(isColdStart({ ...UNKNOWN_READINESS, state: "ready" })).toBe(false);
    expect(isColdStart({ ...UNKNOWN_READINESS, state: "always_on" })).toBe(false);
    expect(isColdStart(UNKNOWN_READINESS)).toBe(false);
  });
});
