import type PaystackPop from "@paystack/inline-js";
import type { PaystackError, PaystackTransaction } from "@paystack/inline-js";

export interface OpenPaystackCheckoutArgs {
  accessCode: string;
  publicKey: string;
  reference: string;
  onLoad?: () => void;
  onSuccess: (reference: string) => void;
  onCancel: () => void;
  onError: (info: { loaded: boolean; message: string }) => void;
  onBankTransferConfirmationPending?: (reference: string) => void;
}

let cachedPopup: PaystackPop | null = null;

/**
 * Instantiating `new PaystackPop()` immediately appends two iframes onto
 * `document.body` and registers a window message listener. Keeping a lazy
 * browser singleton ensures nothing touches the DOM on page mount and retries
 * reuse the same popup controller instead of stacking iframes.
 */
async function getPaystackInstance(): Promise<PaystackPop> {
  if (cachedPopup) return cachedPopup;
  const mod = await import("@paystack/inline-js");
  const PaystackConstructor = mod.default;
  cachedPopup = new PaystackConstructor();
  return cachedPopup;
}

export function resetPaystackInstanceForTest(): void {
  cachedPopup = null;
}

/**
 * Open Paystack's v2 Inline checkout overlay for a server-initialized
 * `accessCode`. Passes `publicKey` (`key`) alongside `accessCode` so Apple Pay
 * merchant validation works cleanly inside the Paystack iframe, and guards
 * against duplicate `onError` + rejected-Promise callbacks.
 */
export async function openPaystackCheckout({
  accessCode,
  publicKey,
  reference,
  onLoad,
  onSuccess,
  onCancel,
  onError,
  onBankTransferConfirmationPending,
}: OpenPaystackCheckoutArgs): Promise<void> {
  let loaded = false;
  let settled = false;

  const failOnce = (message: string) => {
    if (settled) return;
    settled = true;
    onError({ loaded, message });
  };

  try {
    const popup = await getPaystackInstance();
    await popup.checkout({
      accessCode,
      ...(publicKey ? { key: publicKey } : {}),
      onLoad: () => {
        loaded = true;
        onLoad?.();
      },
      onSuccess: (tx: PaystackTransaction) => {
        if (settled) return;
        settled = true;
        onSuccess(tx?.reference || tx?.trxref || reference);
      },
      onCancel: () => {
        if (settled) return;
        settled = true;
        onCancel();
      },
      onError: (err: PaystackError) => {
        failOnce(err?.message || "Payment form could not be completed.");
      },
      onBankTransferConfirmationPending: () => {
        if (settled) return;
        settled = true;
        if (onBankTransferConfirmationPending) {
          onBankTransferConfirmationPending(reference);
        } else {
          onSuccess(reference);
        }
      },
    });
  } catch (err) {
    failOnce(err instanceof Error ? err.message : "Could not open Paystack checkout.");
  }
}
