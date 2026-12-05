import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { ApiError } from '../common/errors/api-error';
import type { AppConfig } from '../config/app-config';
import { outboundTraceparent } from '../observability/correlation';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { bodyOf } from './http';
import type { Answer } from './interfaces/answer.interface';
import type { Peer } from './interfaces/peer.interface';

/**
 * One GET to another service's contract, shared by the three peer clients: a
 * timeout per attempt, retried with backoff on no answer or a 5xx, never on a
 * 4xx - a refusal is an answer. No answer at all is `503
 * dependency-unavailable`, and so is a 400, 401 or 403: a request or token we
 * were refused is a fault of ours, not a fact about the record. Never called
 * inside a transaction.
 */
@Injectable()
export class PeerCaller {
  private readonly log = new Logger('dependency');

  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly metrics: Metrics,
  ) {}

  async get(peer: Peer, url: string, headers: Record<string, string>): Promise<Answer> {
    try {
      const answer = await this.attempts(peer, url, headers);
      this.metrics.call(peer, answer.status === 200 ? 'ok' : 'refused');
      if (answer.status === 401 || answer.status === 403 || answer.status === 400) throw ApiError.dependencyUnavailable();
      return answer;
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) this.metrics.call(peer, 'unavailable');
      throw err;
    }
  }

  private async attempts(peer: Peer, url: string, headers: Record<string, string>): Promise<Answer> {
    const retries = this.config.get('DEPENDENCY_RETRIES', { infer: true });
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await firstValueFrom(
          this.http.get(url, {
            headers: { ...headers, traceparent: outboundTraceparent(), accept: 'application/json' },
            validateStatus: () => true,
            signal: AbortSignal.timeout(this.config.get('DEPENDENCY_TIMEOUT_MS', { infer: true })),
          }),
        );
        if (res.status < 500) return { status: res.status, body: bodyOf(res.data) };
        this.log.warn(`${peer} answered ${res.status}`, { detail: String(attempt) });
      } catch (err) {
        this.log.warn(`${peer} unreachable`, { detail: errorCode(err) });
      }
      if (attempt >= retries) throw ApiError.dependencyUnavailable();
      await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
    }
  }
}
