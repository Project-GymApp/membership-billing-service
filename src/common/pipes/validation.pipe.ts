import { ValidationPipe } from '@nestjs/common';
import type { ValidationError } from 'class-validator';
import { ApiError } from '../errors/api-error';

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
