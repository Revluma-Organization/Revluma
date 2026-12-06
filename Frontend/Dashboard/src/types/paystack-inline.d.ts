declare module "@paystack/inline-js" {
  export interface PaystackTransaction {
    reference?: string;
    trxref?: string;
    trans?: string;
    status?: string;
    message?: string;
    transaction?: string;
  }

  export interface PaystackError {
    message?: string;
    type?: string;
    code?: string;
  }

  export interface PaystackCheckoutOptions {
    accessCode: string;
    key?: string;
    onLoad?: () => void;
    onSuccess?: (transaction: PaystackTransaction) => void;
    onCancel?: () => void;
    onError?: (error: PaystackError) => void;
    onBankTransferConfirmationPending?: () => void;
  }

  export default class PaystackPop {
    checkout(options: PaystackCheckoutOptions): Promise<unknown>;
    resumeTransaction(
      accessCode: string,
      callbacks?: Omit<PaystackCheckoutOptions, "accessCode" | "key">,
    ): Promise<unknown>;
    cancelTransaction(id?: string): void;
  }
}
