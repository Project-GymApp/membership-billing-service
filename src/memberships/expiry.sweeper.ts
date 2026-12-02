import { Injectable, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { asSystem, withTenant } from '../database/db';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { ObservabilityModule } from '../observability/observability.module';
import { expireIfDue } from './records';

/**
 * Expires memberships with no one doing anything (FR-011, research R-409).
 * Due rows are found across gyms in the untenanted schedule; each is then
 * expired inside its own gym's scope by `expireIfDue`, which changes only a
 * membership still ACTIVE - so a sweep after downtime, two instances, or an
 * inline expiry at a sale (research R-407) never expire one twice. Ended
 * memberships closed their row and are never touched.
 */
const BATCH = 200;

@Injectable()
export class ExpirySweeper {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly log = new Logger('expiry');

  constructor(private readonly metrics: Metrics) {}

  start(intervalMs: number): void {
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** One pass. Never throws: a database outage waits for the next. */
  async sweep(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let expired = 0;
    try {
      const { rows } = await asSystem((tx) =>
        tx.query<{ membership_id: string; tenant_id: string }>(
          `SELECT membership_id, tenant_id FROM expiry_schedule
            WHERE done_at IS NULL AND due_at <= now() ORDER BY due_at LIMIT $1`,
          [BATCH],
        ),
      );
      for (const due of rows) {
        const done = await withTenant(due.tenant_id, async (tx) => {
          const changed = await expireIfDue(tx, due.tenant_id, due.membership_id);
          // Already expired or ended elsewhere: close its row. An ACTIVE one not yet past its end stays open, for readiness to see.
          if (!changed) {
            await tx.query(
              `UPDATE expiry_schedule SET done_at = now() WHERE membership_id = $1 AND done_at IS NULL
                 AND EXISTS (SELECT 1 FROM memberships WHERE id = $1 AND status <> 'ACTIVE')`,
              [due.membership_id],
            );
          }
          return changed;
        });
        if (done) {
          expired++;
          this.metrics.membershipExpired();
        }
      }
    } catch (err) {
      this.log.warn('expiry pass failed', { detail: errorCode(err) });
    } finally {
      this.running = false;
    }
    return expired;
  }
}

/** The sweeper, once per process, in the core; stopped before the pool closes. */
@Module({ imports: [ObservabilityModule], providers: [ExpirySweeper], exports: [ExpirySweeper] })
export class ExpiryModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly sweeper: ExpirySweeper,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.sweeper.start(this.config.get('EXPIRY_INTERVAL_MS', { infer: true }));
  }

  onModuleDestroy(): void {
    this.sweeper.stop();
  }
}
