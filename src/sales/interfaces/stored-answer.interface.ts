/** A sale's answer, kept under its Idempotency-Key. */
export interface Stored {
  readonly status: number;
  readonly body: unknown;
}
