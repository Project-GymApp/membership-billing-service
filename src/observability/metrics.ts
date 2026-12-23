import { Injectable } from '@nestjs/common';
import { Counter, Histogram, Registry } from 'prom-client';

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

  private readonly online = new Histogram({
    name: 'billing_online_payment_completion_seconds',
    help: 'Time from an approval to its sale, or to being kept without one, by outcome',
    labelNames: ['outcome'] as const,
    buckets: [0.5, 1, 2, 5, 10, 60, 300, 3600],
    registers: [this.registry],
  });

  event(type: string): void {
    this.published.inc({ type });
  }

  sale(kind: 'enrollment' | 'renewal' | 'payment', outcome: string): void {
    this.sales.inc({ kind, outcome });
  }

  onlinePaymentSettled(outcome: string, seconds: number): void {
    this.online.observe({ outcome }, seconds);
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
