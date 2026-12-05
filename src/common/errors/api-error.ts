/** A refusal with fixed text: a slug and title per case, never anything from the request. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly slug: string,
    readonly title: string,
    readonly detail?: string,
    readonly fields: readonly string[] = [],
    /** Figures the caller needs to act, e.g. the new total. Never request values. */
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

  /** The If-Match version is stale: someone changed it first. */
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
