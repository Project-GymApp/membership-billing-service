/** A calendar date with no time or zone; `m` runs 1-12. */
export interface LocalDate {
  readonly y: number;
  readonly m: number;
  readonly d: number;
}
