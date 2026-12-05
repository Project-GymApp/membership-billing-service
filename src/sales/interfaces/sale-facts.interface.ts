import type { OperatingConfiguration } from '../../clients/interfaces/operating-configuration.interface';
import type { PurchasableTerms } from '../../clients/interfaces/purchasable-terms.interface';

/** What a sale is checked against, read before its transaction. */
export interface Facts {
  readonly terms: PurchasableTerms;
  readonly config: OperatingConfiguration;
}
