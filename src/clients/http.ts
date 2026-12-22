import type { ClassConstructor } from 'class-transformer';
import { parseAs } from '../common/validation/parse-as';

export function readAs<T extends object>(dto: ClassConstructor<T>, body: Record<string, unknown>): T | undefined {
  try {
    return parseAs(dto, body);
  } catch {
    return undefined;
  }
}

export function bodyOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

export function problemSlug(body: Record<string, unknown>): string | undefined {
  return typeof body.type === 'string' ? body.type.split('/').pop() : undefined;
}
