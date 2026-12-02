import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { Response } from 'express';
import { currentContext } from '../observability/correlation';
import { Logger, errorCode } from '../observability/logging';

/**
 * 001's error shape for every response that is not a success. Nothing from the
 * request is echoed: only ApiError's fixed text, or a generic title per status,
 * reaches a response.
 */
const TYPE_BASE = 'https://virtue.app/errors/';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly slug: string,
    readonly title: string,
    readonly detail?: string,
    readonly fields: readonly string[] = [],
    /** Figures the caller needs to act, e.g. the new total (research R-415). Never request values. */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(title);
  }

  static unauthorized(): ApiError {
    return new ApiError(401, 'unauthorized', 'Authentication required');
  }

  static forbidden(): ApiError {
    return new ApiError(403, 'forbidden', 'Permission required');
  }

  static badRequest(fields: readonly string[]): ApiError {
    return new ApiError(400, 'bad-request', 'Malformed request', undefined, fields);
  }

  /** Unknown, or another gym's - indistinguishable on purpose. */
  static notFound(): ApiError {
    return new ApiError(404, 'not-found', 'Not found');
  }

  /** A billing rule refused the change; `slug` names which. */
  static conflict(slug: string, title: string, extra: Record<string, unknown> = {}): ApiError {
    return new ApiError(409, slug, title, undefined, [], extra);
  }

  static unprocessable(slug: string, title: string): ApiError {
    return new ApiError(422, slug, title);
  }

  /** The If-Match version is stale: someone changed it first (research R-311). */
  static preconditionFailed(): ApiError {
    return new ApiError(412, 'version-mismatch', 'Changed since it was read');
  }

  static preconditionRequired(): ApiError {
    return new ApiError(428, 'if-match-required', 'If-Match is required');
  }

  static dependencyUnavailable(): ApiError {
    return new ApiError(503, 'dependency-unavailable', 'A required service is unavailable', 'Safe to retry.');
  }
}

const GENERIC: Record<number, [string, string]> = {
  400: ['bad-request', 'Malformed request'],
  401: ['unauthorized', 'Authentication required'],
  403: ['forbidden', 'Permission required'],
  404: ['not-found', 'Not found'],
  405: ['method-not-allowed', 'Method not allowed'],
};

@Catch()
export class ErrorFilter implements ExceptionFilter {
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
