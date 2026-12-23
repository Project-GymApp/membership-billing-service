import type { Order } from '../entities/order.entity';
import type { OrderStatus } from './order-status.interface';

export interface OrderView {
  readonly orderId: string;
  readonly kind: Order['kind'];
  readonly planId: string;
  readonly planName: string;
  readonly branchId: string;
  readonly durationValue: number;
  readonly durationUnit: string;
  readonly basePrice: number;
  readonly enrollmentFee: number;
  readonly total: number;
  readonly currency: string;
  readonly holdsUntil: string;
  readonly status: OrderStatus;
  readonly closeReason: Order['closeReason'];
  readonly lastAttemptEnded: boolean;
  readonly payUrl: string | null;
  readonly membershipId: string | null;
  readonly paymentId: string | null;
}
