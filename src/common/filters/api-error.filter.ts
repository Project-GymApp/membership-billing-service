import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { Response } from 'express';
import { currentContext } from '../../observability/correlation';
import { Logger, errorCode } from '../../observability/logging';
import { ApiError } from '../errors/api-error';

/**
 * The platform's error shape for every response that is not a success. Nothing from the
 * request is echoed: only ApiError's fixed text, or a generic title per status,
 * reaches a response.
 */
const TYPE_BASE = 'https://virtue.app/errors/';

const GENERIC: Record<number, [string, string]> = {
  400: ['bad-request', 'Malformed request'],
  401: ['unauthorized', 'Authentication required'],
  403: ['forbidden', 'Permission required'],
  404: ['not-found', 'Not found'],
  405: ['method-not-allowed', 'Method not allowed'],
};

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let slug = 'internal';
    let title = 'Unexpected error';
    let detail: string | undefined;
    let fields: readonly string[] = [];
    let extra: Record<string, unknown> = {};

    if (exception instanceof ApiError) {
      ({ status, slug, title, detail, fields, extra } = exception);
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      [slug, title] = GENERIC[status] ?? ['error', 'Request failed'];
    } else {
      this.log.error('unhandled error', { detail: errorCode(exception) });
    }

    res.status(status).type('application/problem+json').json({
      type: TYPE_BASE + slug,
      title,
      status,
      ...(detail ? { detail } : {}),
      ...(fields.length ? { fields } : {}),
      ...extra,
      traceId: currentContext()?.traceId,
    });
  }
}
