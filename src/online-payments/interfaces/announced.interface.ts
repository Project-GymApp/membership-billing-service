import type { OnlinePayment } from '../entities/online-payment.entity';

export type Announced = {
  readonly state: OnlinePayment['state'];
  readonly outcome: OnlinePayment['outcome'];
  readonly reason: OnlinePayment['unsoldReason'];
};
