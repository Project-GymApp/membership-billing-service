import { Injectable } from '@nestjs/common';
import { IsNull, Raw } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { CompletionService } from './completion.service';
import { OnlinePaymentWork } from './entities/online-payment-work.entity';

const BATCH = 50;
const FIRST_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 5 * 60_000;

@Injectable()
export class CompletionWorker {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly log = new Logger('completion');

  constructor(
    private readonly completion: CompletionService,
    private readonly transaction: TenantTransaction,
  ) {}

  start(intervalMs: number): void {
    void this.pass();
    this.timer = setInterval(() => void this.pass(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async pass(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const due = await this.transaction.system((em) =>
        em.find(OnlinePaymentWork, {
          where: { doneAt: IsNull(), nextAttemptAt: Raw((at) => `${at} <= now()`) },
          order: { nextAttemptAt: 'ASC' },
          take: BATCH,
        }),
      );
      for (const work of due) await this.attempt(work);
    } catch (err) {
      this.log.warn('completion pass failed', { detail: errorCode(err) });
    } finally {
      this.running = false;
    }
  }

  private async attempt(work: OnlinePaymentWork): Promise<void> {
    try {
      await this.completion.complete(work.tenantId, work.onlinePaymentId);
    } catch (err) {
      this.log.warn('payment not completed yet', { detail: errorCode(err) });
      const pause = Math.min(FIRST_PAUSE_MS * 2 ** Math.min(work.attempts, 10), LONGEST_PAUSE_MS);
      await this.transaction.system((em) =>
        em.update(OnlinePaymentWork, { onlinePaymentId: work.onlinePaymentId }, {
          attempts: () => 'attempts + 1', nextAttemptAt: new Date(Date.now() + pause),
        }),
      );
    }
  }
}
