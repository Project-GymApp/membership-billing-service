import { type ClassConstructor, plainToInstance } from 'class-transformer';
import { type ValidationError, validateSync } from 'class-validator';

export class ValidationFailed extends Error {
  constructor(readonly fields: readonly string[]) {
    super(`invalid: ${fields.join(', ')}`);
  }
}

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
