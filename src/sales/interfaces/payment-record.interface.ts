export interface PaymentRecord {
  readonly paymentId: string;
  readonly receiptNumber: number;
  readonly amountCents: number;
  readonly methodName: string;
}
