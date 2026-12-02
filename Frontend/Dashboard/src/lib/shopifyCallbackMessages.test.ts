import { describe, expect, it } from "vitest";
import { shopifyCallbackFailure } from "./shopifyCallbackMessages";

const reference = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("shopifyCallbackFailure", () => {
  it.each([
    ["session_expired", "Shopify Connection Timed Out"],
    ["session_replaced", "A Newer Connection Was Started"],
    ["shop_mismatch", "A Different Store Was Approved"],
    ["already_processed", "This Approval Was Already Used"],
    ["verification_unavailable", "Could Not Verify Just Now"],
    ["workspace_not_found", "Workspace Not Found"],
    ["invalid_callback", "Shopify Response Not Verified"],
    ["connection_failed", "Connection Not Completed"],
  ])("explains %s in plain language with a next step", (reason, title) => {
    const failure = shopifyCallbackFailure(reason, reference);
    expect(failure.title).toBe(title);
    expect(failure.message).toMatch(/try again|Connect Shopify|start the connection again/i);
    expect(failure.message).toContain(`Reference: ${reference}.`);
    expect(failure.message).not.toMatch(/oauth|state validation|hmac|_/i);
  });

  it("falls back to a generic message for unknown or missing reasons", () => {
    expect(shopifyCallbackFailure("something_new", null).title).toBe("Connection Not Completed");
    expect(shopifyCallbackFailure(null, null).title).toBe("Connection Not Completed");
    expect(shopifyCallbackFailure("__proto__", null).title).toBe("Connection Not Completed");
  });

  it("never echoes an arbitrary reference from the URL", () => {
    expect(shopifyCallbackFailure("session_expired", "<script>alert(1)</script>").message).not.toContain("Reference");
    expect(shopifyCallbackFailure("session_expired", null).message).not.toContain("Reference");
  });
});
