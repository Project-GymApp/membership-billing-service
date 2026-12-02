import { Injectable } from '@nestjs/common';
import { Counter, Registry } from 'prom-client';

/**
 * No tenant label (as 005-007): tenant identity is in logs, without a series per
 * gym. Labels are closed sets: event types, sale kinds, outcome codes.
 */
@Injectable()
export class Metrics {
  readonly registry = new Registry();

  private readonly published = new Counter({
    name: 'billing_events_published_total',
    help: 'Events published from the outbox',
    labelNames: ['type'] as const,
    registers: [this.registry],
  });

  private readonly sales = new Counter({
    name: 'billing_sales_total',
    help: 'Sales by kind and outcome',
    labelNames: ['kind', 'outcome'] as const,
    registers: [this.registry],
  });

  private readonly expired = new Counter({
    name: 'billing_memberships_expired_total',
    help: 'Memberships expired by the sweeper or inline at a sale',
    registers: [this.registry],
  });

  private readonly dependency = new Counter({
    name: 'billing_dependency_calls_total',
    help: 'Outbound calls by dependency and outcome',
    labelNames: ['dependency', 'outcome'] as const,
    registers: [this.registry],
  });

  event(type: string): void {
    this.published.inc({ type });
  }

  sale(kind: 'enrollment' | 'renewal' | 'payment', outcome: string): void {
    this.sales.inc({ kind, outcome });
  }

  membershipExpired(): void {
    this.expired.inc();
  }

  call(dependency: 'people' | 'organization' | 'catalog' | 'auth', outcome: 'ok' | 'refused' | 'unavailable'): void {
    this.dependency.inc({ dependency, outcome });
  }

  scrape(): Promise<string> {
    return this.registry.metrics();
  }
}
