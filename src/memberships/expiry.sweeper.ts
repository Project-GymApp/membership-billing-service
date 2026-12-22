import { Injectable } from '@nestjs/common';
import { IsNull, Raw } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { ExpirySchedule } from './entities/expiry-schedule.entity';
import { Membership } from './entities/membership.entity';
import { MembershipRecords } from './membership-records.service';

const BATCH = 200;

@Injectable()
export class ExpirySweeper {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly log = new Logger('expiry');

  constructor(
    private readonly metrics: Metrics,
    private readonly records: MembershipRecords,
    private readonly transaction: TenantTransaction,
  ) {}

  start(intervalMs: number): void {
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async sweep(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let expired = 0;
    try {
      const rows = await this.transaction.system((em) =>
        em.find(ExpirySchedule, {
          select: { membershipId: true, tenantId: true },
          where: { doneAt: IsNull(), dueAt: Raw((at) => `${at} <= now()`) },
          order: { dueAt: 'ASC' },
          take: BATCH,
        }),
      );
      for (const due of rows) {
        const done = await this.transaction.run(due.tenantId, async (em) => {
          const changed = await this.records.expireIfDue(em, due.tenantId, due.membershipId);
          if (!changed) {
            const m = await em.findOne(Membership, { select: { status: true }, where: { id: due.membershipId } });
            if (m && m.status !== 'ACTIVE') {
              await em.update(ExpirySchedule, { membershipId: due.membershipId, doneAt: IsNull() }, { doneAt: () => 'now()' });
            }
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
