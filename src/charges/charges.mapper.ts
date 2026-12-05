import type { ChargeRow } from './interfaces/charge-row.interface';
import type { PaymentRow } from './interfaces/payment-row.interface';

export const chargeView = (r: ChargeRow) => ({
  chargeId: r.id,
  clientId: r.client_id,
  origin: r.origin,
  description: describe(r),
  amount: Number(r.amount),
  currency: r.currency,
  dueAt: r.due_at?.toISOString() ?? null,
  status: r.status,
  overdue: r.overdue,
  paymentId: r.payment_id,
  membershipId: r.membership_id,
  voidedAt: r.voided_at?.toISOString() ?? null,
  voidReason: r.void_reason,
  createdAt: r.created_at.toISOString(),
});

export function describe(r: ChargeRow): string {
  if (r.origin === 'ENROLLMENT_FEE') return 'Inscripción';
  const plan = r.terms?.terms?.name;
  return r.origin === 'RENEWAL' ? `Renovación${plan ? ` - ${plan}` : ''}` : 'Membresía';
}

export const paymentView = (r: PaymentRow) => ({
  paymentId: r.id,
  clientId: r.client_id,
  paymentMethodId: r.payment_method_id,
  paymentMethodName: r.method_name,
  receivedByStaffId: r.received_by_staff_id,
  amount: Number(r.amount),
  currency: r.currency,
  paidAt: r.paid_at.toISOString(),
  receiptNumber: r.receipt_number,
  reference: r.reference,
  notes: r.notes,
});
