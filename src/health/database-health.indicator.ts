import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { asSystem } from '../database/db';

const OVERDUE = "interval '10 minutes'";

/**
 * Ready when this service's own database answers and no membership is more than
 * 10 minutes overdue for expiry: a stuck sweeper shows here long before members
 * keep access they no longer have. People, Organization, Catalog and the broker
 * are not part of readiness. A failure carries no detail.
 */
@Injectable()
export class DatabaseHealthIndicator {
  constructor(private readonly indicator: HealthIndicatorService) {}

  async isHealthy(key: string) {
    const check = this.indicator.check(key);
    try {
      const { rows } = await asSystem((tx) =>
        tx.query<{ overdue: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM expiry_schedule
                           WHERE done_at IS NULL AND due_at < now() - ${OVERDUE}) AS overdue`,
        ),
      );
      return rows[0].overdue ? check.down() : check.up();
    } catch {
      return check.down();
    }
  }
}
