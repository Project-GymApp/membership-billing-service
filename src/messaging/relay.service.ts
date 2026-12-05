import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { BrokerService } from './broker.service';

/**
 * Drains the outbox in occurrence order, marking a row published only after the
 * broker confirms it. At-least-once: a crash between confirm
 * and commit republishes, which every consumer deduplicates on eventId. A
 * failure stops the pass so order is kept.
 */
const BATCH = 100;

@Injectable()
export class RelayService {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly log = new Logger('relay');

  constructor(
    private readonly broker: BrokerService,
    private readonly metrics: Metrics,
    private readonly transaction: TenantTransaction,
  ) {}

  start(intervalMs: number): void {
    this.timer = setInterval(() => void this.drain(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** One pass. Never throws: a database or broker outage waits for the next. */
  async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.transaction.system(async (em) => {
        const rows = await em.query<{ id: string; event_type: string; payload: unknown }[]>(
          `SELECT id, event_type, payload FROM outbox
            WHERE published_at IS NULL ORDER BY occurred_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
          [BATCH],
        );
        for (const row of rows) {
          try {
            await this.broker.publish(row.event_type, row.payload, row.id);
          } catch {
            await em.query('UPDATE outbox SET attempts = attempts + 1 WHERE id = $1', [row.id]);
            return;
          }
          await em.query('UPDATE outbox SET published_at = now() WHERE id = $1', [row.id]);
          this.metrics.event(row.event_type);
        }
      });
    } catch (err) {
      this.log.warn('relay pass failed', { detail: errorCode(err) });
    } finally {
      this.running = false;
    }
  }
}
