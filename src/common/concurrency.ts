import { ApiError } from './error.filter';

/**
 * Optimistic concurrency (research R-311). A read returns the row's version as
 * an ETag; a change must send it back as If-Match. Missing is 428.
 */
export function ifMatch(header: string | undefined): number {
  if (header === undefined) throw ApiError.preconditionRequired();
  const m = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
  if (!m) throw ApiError.preconditionFailed();
  return Number(m[1]);
}

export const etag = (version: number): string => `"${version}"`;

/** Opaque keyset cursors: [sortKey, id], base64url. */
export function encodeCursor(key: string, id: string): string {
  return Buffer.from(JSON.stringify([key, id])).toString('base64url');
}

export function decodeCursor(text: string | undefined): [string, string] | undefined {
  if (text === undefined) return undefined;
  try {
    const v = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string') return [v[0], v[1]];
  } catch {
    // fall through
  }
  throw ApiError.badRequest(['cursor']);
}

/** PostgreSQL error codes this service turns into answers. */
export const pgCode = (err: unknown): string | undefined => (err as { code?: string })?.code;
export const pgConstraint = (err: unknown): string | undefined => (err as { constraint?: string })?.constraint;
