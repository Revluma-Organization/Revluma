import { beforeEach, describe, expect, it, vi } from "vitest";

const constructorSpy = vi.fn();
const checkoutSpy = vi.fn();

vi.mock("@paystack/inline-js", () => ({
  default: class MockPaystackPop {
    constructor() {
      constructorSpy();
    }
    checkout(opts: Record<string, unknown>) {
      return checkoutSpy(opts);
    }
  },
}));

import { openPaystackCheckout, resetPaystackInstanceForTest } from "./paystackInline";

beforeEach(() => {
  resetPaystackInstanceForTest();
  constructorSpy.mockClear();
  checkoutSpy.mockReset();
});

describe("paystackInline", () => {
  it("instantiates PaystackPop lazily on user action as a singleton and passes public key with accessCode", async () => {
    expect(constructorSpy).not.toHaveBeenCalled();

    checkoutSpy.mockImplementation(async (opts: { onLoad?: () => void; onSuccess?: (tx: { reference: string }) => void }) => {
      opts.onLoad?.();
      opts.onSuccess?.({ reference: "rev_ref_1" });
    });

    const onSuccess = vi.fn();
    await openPaystackCheckout({
      accessCode: "acc_1",
      publicKey: "pk_test_123",
      reference: "rev_ref_1",
      onSuccess,
      onCancel: vi.fn(),
      onError: vi.fn(),
    });

    expect(constructorSpy).toHaveBeenCalledTimes(1);
    expect(checkoutSpy).toHaveBeenCalledWith(
      expect.objectContaining({ accessCode: "acc_1", key: "pk_test_123" }),
    );
    expect(onSuccess).toHaveBeenCalledWith("rev_ref_1");

    // Second invocation reuses the same PaystackPop instance instead of stacking iframes.
    await openPaystackCheckout({
      accessCode: "acc_2",
      publicKey: "pk_test_123",
      reference: "rev_ref_2",
      onSuccess,
      onCancel: vi.fn(),
      onError: vi.fn(),
    });
    expect(constructorSpy).toHaveBeenCalledTimes(1);
  });

  it("deduplicates onError when checkout both calls onError and rejects", async () => {
    checkoutSpy.mockImplementation(async (opts: { onError?: (err: { message: string }) => void }) => {
      opts.onError?.({ message: "Popup failed" });
      throw new Error("Popup failed");
    });

    const onError = vi.fn();
    await openPaystackCheckout({
      accessCode: "acc_bad",
      publicKey: "pk_test_123",
      reference: "rev_bad",
      onSuccess: vi.fn(),
      onCancel: vi.fn(),
      onError,
    });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith({ loaded: false, message: "Popup failed" });
  });
});
