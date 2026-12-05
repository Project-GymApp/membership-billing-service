/** The gym's operating configuration, as Organization answers it. */
export interface OperatingConfiguration {
  readonly currency: string;
  readonly timezone: string;
  readonly enrollmentFee: number;
}
