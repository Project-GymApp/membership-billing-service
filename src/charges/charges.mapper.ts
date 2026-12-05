import type { Charge } from './entities/charge.entity';
import type { Payment } from './entities/payment.entity';

/** Pending past its due date; derived on every read, never stored. */
export const isOverdue = (c: Charge) => c.status === 'PENDING' && c.dueAt !== null && c.dueAt.getTime() < Date.now();

export const chargeView = (c: Charge) => ({
  chargeId: c.id,
  clientId: c.clientId,
  origin: c.origin,
  description: describe(c),
  amount: c.amount,
  currency: c.currency,
  dueAt: c.dueAt?.toISOString() ?? null,
  status: c.status,
  overdue: isOverdue(c),
  paymentId: c.paymentId,
  membershipId: c.membershipId,
  voidedAt: c.voidedAt?.toISOString() ?? null,
  voidReason: c.voidReason,
  createdAt: c.createdAt.toISOString(),
});

export function describe(c: Charge): string {
  if (c.origin === 'ENROLLMENT_FEE') return 'Inscripción';
  const plan = (c.terms as { terms?: { name?: string } } | null)?.terms?.name;
  return c.origin === 'RENEWAL' ? `Renovación${plan ? ` - ${plan}` : ''}` : 'Membresía';
}

export const paymentView = (p: Payment, methodName: string) => ({
  paymentId: p.id,
  clientId: p.clientId,
  paymentMethodId: p.paymentMethodId,
  paymentMethodName: methodName,
  receivedByStaffId: p.receivedByStaffId,
  amount: p.amount,
  currency: p.currency,
  paidAt: p.paidAt.toISOString(),
  receiptNumber: p.receiptNumber,
  reference: p.reference,
  notes: p.notes,
});
