import { ValidationPipe } from '@nestjs/common';
import { Transform } from 'class-transformer';
import type { ValidationError } from 'class-validator';
import { ApiError } from './error.filter';

/**
 * Validates every body and query at the trust boundary against its DTO. An
 * unknown field is refused, not stripped. A failure names the fields at fault
 * and never their values - a body here may hold a password.
 */
export function validationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    // The errors hold the submitted values; only property names leave here.
    validationError: { target: false, value: false },
    exceptionFactory: (errors: ValidationError[]) =>
      new ApiError(400, 'bad-request', 'Malformed request', undefined, [...new Set(errors.map((e) => e.property || '(body)'))]),
  });
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Trims a string before it is validated, as the contract's names are compared trimmed. */
export const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));
