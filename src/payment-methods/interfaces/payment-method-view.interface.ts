export interface PaymentMethodView {
  readonly paymentMethodId: string;
  readonly name: string;
  readonly description: string | null;
  readonly displayOrder: number;
  readonly kind: 'STAFF' | 'ONLINE';
  readonly status: 'ACTIVE' | 'INACTIVE';
  readonly version: number;
}
