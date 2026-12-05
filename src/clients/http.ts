import type { ClassConstructor } from 'class-transformer';
import { parseAs } from '../common/validation/parse-as';

/** A peer's answer read as `dto`, or undefined when it cannot be read; the caller gives that its meaning. */
export function readAs<T extends object>(dto: ClassConstructor<T>, body: Record<string, unknown>): T | undefined {
  try {
    return parseAs(dto, body);
  } catch {
    return undefined;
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
