import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isShopifyEmbedded,
  navigateTopOrAppBridge,
  obtainShopifyIdToken,
  readShopifyContext,
  requestShopifySessionExchange,
} from "./appBridge";

describe("Shopify App Bridge v4 client", () => {
  const originalUrl = window.location.href;

  beforeEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/dashboard/overview");
    delete (window as unknown as { shopify?: unknown }).shopify;
  });

  afterEach(() => {
    window.history.replaceState({}, "", originalUrl);
    vi.restoreAllMocks();
  });

  it("reads host, shop, charge_id, and embedded state from URL search params", () => {
    window.history.replaceState(
      {},
      "",
      "/dashboard/overview?shop=store.myshopify.com&host=YWRtaW4uc2hvcGlmeS5jb20=&embedded=1&id_token=hdr.pld.sig&charge_id=987",
    );

    const ctx = readShopifyContext();
    expect(ctx.shop).toBe("store.myshopify.com");
    expect(ctx.host).toBe("YWRtaW4uc2hvcGlmeS5jb20=");
    expect(ctx.embedded).toBe(true);
    expect(ctx.idToken).toBe("hdr.pld.sig");
    expect(ctx.chargeId).toBe("987");
    expect(isShopifyEmbedded()).toBe(true);
  });

  it("prefers window.shopify.idToken() over URL id_token when available", async () => {
    window.history.replaceState({}, "", "/dashboard/overview?id_token=stale.hdr.sig");
    (window as unknown as { shopify: { idToken: () => Promise<string> } }).shopify = {
      idToken: vi.fn().mockResolvedValue("fresh.bridge.jwt"),
    };

    const token = await obtainShopifyIdToken();
    expect(token).toBe("fresh.bridge.jwt");
  });

  it("falls back to URL id_token when App Bridge global is absent", async () => {
    window.history.replaceState({}, "", "/dashboard/overview?id_token=url.launch.jwt");
    const token = await obtainShopifyIdToken();
    expect(token).toBe("url.launch.jwt");
  });

  it("exchanges the Shopify ID token and strips transient launch params while retaining charge_id", async () => {
    window.history.replaceState(
      {},
      "",
      "/dashboard/checkout?shop=demo.myshopify.com&host=abc&embedded=1&id_token=hdr.payload.sig&hmac=sig&timestamp=1700&charge_id=4242",
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            access_token: "bearer_tok",
            active_organization_id: "org_1",
            role: "owner",
            user: { id: "u1", email: "merchant@demo.myshopify.com", full_name: "Demo Store" },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const res = await requestShopifySessionExchange("https://api.getrevluma.com/api/v1");
    expect(res?.access_token).toBe("bearer_tok");
    expect(res?.user.email).toBe("merchant@demo.myshopify.com");
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.getrevluma.com/api/v1/shopify/session-exchange",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      }),
    );

    const params = new URLSearchParams(window.location.search);
    expect(params.get("id_token")).toBeNull();
    expect(params.get("hmac")).toBeNull();
    expect(params.get("timestamp")).toBeNull();
    expect(params.get("charge_id")).toBe("4242");
    expect(params.get("shop")).toBe("demo.myshopify.com");
  });

  it("breaks out to _top when embedded and blocks unsafe protocols", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => ({}) as Window);
    window.history.replaceState({}, "", "/dashboard/checkout?embedded=1&host=abc");

    navigateTopOrAppBridge("https://admin.shopify.com/store/demo/charges/confirm");
    expect(openSpy).toHaveBeenCalledWith("https://admin.shopify.com/store/demo/charges/confirm", "_top");

    openSpy.mockClear();
    navigateTopOrAppBridge("javascript:alert(1)");
    expect(openSpy).not.toHaveBeenCalled();
  });
});
