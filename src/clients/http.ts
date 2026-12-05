import type { ClassConstructor } from 'class-transformer';
import { ApiError } from '../common/errors/api-error';
import { parseAs } from '../common/validation/parse-as';

/** A peer's answer read as `dto`; one that cannot be read is the peer failing. */
export function answerAs<T extends object>(dto: ClassConstructor<T>, body: Record<string, unknown>): T {
  try {
    return parseAs(dto, body);
  } catch {
    throw ApiError.dependencyUnavailable();
  }
}

/** A response body as an object; anything that did not parse as one reads as `{}`. */
export function bodyOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

/** The problem type's last segment, e.g. `plan-archived`, or undefined. */
export function problemSlug(body: Record<string, unknown>): string | undefined {
  return typeof body.type === 'string' ? body.type.split('/').pop() : undefined;
}
