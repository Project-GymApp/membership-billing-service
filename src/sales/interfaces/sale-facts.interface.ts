import type { OperatingConfiguration } from '../../clients/interfaces/operating-configuration.interface';
import type { PurchasableTerms } from '../../clients/interfaces/purchasable-terms.interface';

export interface Facts {
  readonly terms: PurchasableTerms;
  readonly config: OperatingConfiguration;
}
