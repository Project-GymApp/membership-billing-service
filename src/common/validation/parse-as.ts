import { type ClassConstructor, plainToInstance } from 'class-transformer';
import { type ValidationError, validateSync } from 'class-validator';

/** Names the properties that failed - never their values, which may be personal data. */
export class ValidationFailed extends Error {
  constructor(readonly fields: readonly string[]) {
    super(`invalid: ${fields.join(', ')}`);
  }
}

/**
 * Validates input that does not arrive through an HTTP route - a consumed
 * message, a peer service's answer - against its DTO, by the same mechanism as
 * the request pipe. Returns the typed instance or throws
 * ValidationFailed; the caller decides what a failure means (set the message
 * aside, treat the peer as failing).
 */
export function parseAs<T extends object>(dto: ClassConstructor<T>, value: unknown, options: { forbidUnknown?: boolean } = {}): T {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationFailed(['(body)']);
  const instance = plainToInstance(dto, value);
  const errors = validateSync(instance, {
    whitelist: true,
    forbidNonWhitelisted: options.forbidUnknown ?? false,
    validationError: { target: false, value: false },
  });
  if (errors.length) throw new ValidationFailed(paths(errors));
  return instance;
}

function paths(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((e) => {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    return e.children?.length ? paths(e.children, path) : [path];
  });
}
