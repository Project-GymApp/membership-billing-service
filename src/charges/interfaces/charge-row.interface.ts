export interface ChargeRow {
  id: string;
  client_id: string;
  origin: string;
  enrollment_id: string | null;
  membership_id: string | null;
  amount: string;
  currency: string;
  due_at: Date | null;
  status: 'PENDING' | 'PAID' | 'VOIDED';
  payment_id: string | null;
  voided_at: Date | null;
  void_reason: string | null;
  terms: { terms?: { name?: string } } | null;
  created_at: Date;
  overdue: boolean;
}
