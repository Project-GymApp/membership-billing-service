export interface PaymentMethodRow {
  id: string;
  name: string;
  description: string | null;
  display_order: number;
  status: 'ACTIVE' | 'INACTIVE';
  version: number;
}
