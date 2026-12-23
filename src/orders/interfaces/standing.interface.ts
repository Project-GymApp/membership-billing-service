import type { Charge } from '../../charges/entities/charge.entity';
import type { Enrollment } from '../../memberships/entities/enrollment.entity';
import type { Membership } from '../../memberships/entities/membership.entity';

export interface Standing {
  readonly enrollment: Pick<Enrollment, 'id' | 'orderId'> | null;
  readonly active: Pick<Membership, 'id' | 'endsAt' | 'orderId'> | null;
  readonly pending: Pick<Charge, 'id' | 'amount' | 'currency' | 'dueAt'> | null;
}
