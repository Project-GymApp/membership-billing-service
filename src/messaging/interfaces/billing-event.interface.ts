export type BillingEvent =
  | 'billing.enrollment.completed'
  | 'billing.membership.created'
  | 'billing.membership.renewed'
  | 'billing.membership.expired'
  | 'billing.membership.ended'
  | 'billing.charge.created'
  | 'billing.charge.settled'
  | 'billing.charge.voided'
  | 'billing.payment.registered'
  | 'billing.onlinePayment.unsold'
  | 'billing.onlinePayment.resolved';
