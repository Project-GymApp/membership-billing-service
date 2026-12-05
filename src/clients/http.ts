import { ApiError } from '../common/errors/api-error';
import { outboundTraceparent } from '../observability/correlation';
import { Logger, errorCode } from '../observability/logging';

/**
 * One GET to another service's contract (001 *Timeouts and retries*, validation
 * reads): a timeout per attempt, retried with backoff on no answer or a 5xx,
 * never on a 4xx - a refusal is an answer. No answer at all is
 * `503 dependency-unavailable`. Never called inside a transaction (001 FR-242,
 * tests/architecture/no-call-in-transaction.spec.ts).
 */
export interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export interface CallOptions {
  readonly dependency: string;
  readonly timeoutMs: number;
  readonly retries: number;
  readonly headers: Record<string, string>;
}

const log = new Logger('dependency');

export async function getJson(url: string, opts: CallOptions): Promise<Answer> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { ...opts.headers, traceparent: outboundTraceparent(), accept: 'application/json' },
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
      if (res.status < 500) {
        const text = await res.text();
        let body: Record<string, unknown> = {};
        try {
          body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          body = {};
        }
        return { status: res.status, body };
      }
      log.warn(`${opts.dependency} answered ${res.status}`, { detail: String(attempt) });
    } catch (err) {
      log.warn(`${opts.dependency} unreachable`, { detail: errorCode(err) });
    }
    if (attempt >= opts.retries) throw ApiError.dependencyUnavailable();
    await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
  }
}

/** The problem type's last segment, e.g. `plan-archived`, or undefined. */
export function problemSlug(body: Record<string, unknown>): string | undefined {
  return typeof body.type === 'string' ? body.type.split('/').pop() : undefined;
}
