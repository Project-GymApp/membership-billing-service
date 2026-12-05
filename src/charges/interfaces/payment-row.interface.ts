export interface PaymentRow {
  id: string;
  client_id: string;
  payment_method_id: string;
  method_name: string;
  received_by_staff_id: string;
  amount: string;
  currency: string;
  paid_at: Date;
  receipt_number: number;
  reference: string | null;
  notes: string | null;
}
