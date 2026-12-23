import type { OnlinePayment } from '../online-payments/entities/online-payment.entity';
import type { Order } from './entities/order.entity';
import type { OrderStatus } from './interfaces/order-status.interface';

const PAYING_MS = 72 * 60 * 60 * 1000;

export function orderStatus(order: Order, payments: readonly OnlinePayment[], now = new Date()): OrderStatus {
  if (order.state === 'SOLD') return 'SOLD';
  if (order.state === 'CLOSED') return payments.some((p) => p.outcome === 'UNSOLD') ? 'NOT_SOLD' : 'CLOSED';
  if (payments.some((p) => p.state === 'APPROVED' && p.outcome === null)) return 'COMPLETING';
  if (payments.some((p) => p.state === 'STARTED' && p.startedAt!.getTime() > now.getTime() - PAYING_MS)) return 'PAYING';
  return now < order.holdsUntil ? 'OPEN' : 'EXPIRED';
}
