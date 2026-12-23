import type { OnlinePaymentGym } from '../online-payments/entities/online-payment-gym.entity';
import type { OnlinePayment } from '../online-payments/entities/online-payment.entity';
import type { Order } from './entities/order.entity';
import type { OrderView } from './interfaces/order-view.interface';
import { orderStatus } from './order-status';

export function orderView(o: Order, payments: readonly OnlinePayment[], gym: OnlinePaymentGym | null): OrderView {
  const status = orderStatus(o, payments);
  const { terms, basePrice } = o.terms;
  return {
    orderId: o.id,
    kind: o.kind,
    planId: o.planId,
    planName: terms.name,
    branchId: o.branchId,
    durationValue: terms.durationValue,
    durationUnit: terms.durationUnit,
    basePrice,
    enrollmentFee: o.enrollmentFee,
    total: o.total,
    currency: o.currency,
    holdsUntil: o.holdsUntil.toISOString(),
    status,
    closeReason: status === 'CLOSED' ? o.closeReason : null,
    lastAttemptEnded: payments.at(-1)?.state === 'ENDED',
    payUrl: gym?.connected && o.total > 0 && (status === 'OPEN' || status === 'PAYING') ? payAddress(gym.payUrl, o) : null,
    membershipId: o.membershipId,
    paymentId: o.paymentId,
  };
}

function payAddress(base: string, o: Order): string {
  const url = new URL(base);
  url.searchParams.set('gym', o.tenantId);
  url.searchParams.set('order', o.id);
  return url.toString();
}
