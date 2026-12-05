/** A response body as an object; anything that did not parse as one reads as `{}`. */
export function bodyOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

/** The problem type's last segment, e.g. `plan-archived`, or undefined. */
export function problemSlug(body: Record<string, unknown>): string | undefined {
  return typeof body.type === 'string' ? body.type.split('/').pop() : undefined;
}
