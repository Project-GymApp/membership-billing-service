import type { SoldTerms } from '../../memberships/interfaces/new-membership.interface';
import type { SaleMaker } from './sale-maker.interface';

export interface PaidSale {
  readonly tenantId: string;
  readonly maker: SaleMaker;
  readonly clientId: string;
  readonly branchId: string;
  readonly sold: SoldTerms;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly methodId: string;
  readonly paidAt: Date;
  readonly reference?: string;
  readonly notes?: string;
}
