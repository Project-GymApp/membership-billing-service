import { Injectable } from '@nestjs/common';
import { CatalogClient } from '../clients/catalog.client';
import type { OperatingConfiguration } from '../clients/interfaces/operating-configuration.interface';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import type { Session } from '../common/interfaces/session.interface';
import type { Facts } from './interfaces/sale-facts.interface';

@Injectable()
export class SaleFacts {
  constructor(
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly catalog: CatalogClient,
  ) {}

  async forSale(session: Session, dto: { clientId: string; branchId: string; planId: string; code?: string }): Promise<Facts> {
    const [, , config, terms] = await settledInOrder([
      this.people.activeClient(session.tenantId, dto.clientId),
      this.organization.activeBranch(dto.branchId, session.token),
      this.organization.configuration(session.token),
      this.catalog.terms(session.tenantId, dto.planId, dto.branchId, dto.code, new Date()),
    ] as const);
    return { terms, config };
  }

  async forPayment(session: Session, clientId: string): Promise<OperatingConfiguration> {
    const [, config] = await settledInOrder([
      this.people.activeClient(session.tenantId, clientId),
      this.organization.configuration(session.token),
    ] as const);
    return config;
  }

  branchPlans(session: Session, branchId: string, limit?: number, cursor?: string): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams({ ...(limit ? { limit: String(limit) } : {}), ...(cursor ? { cursor } : {}) }).toString();
    return this.catalog.branchPlans(session.tenantId, branchId, qs ? `?${qs}` : '');
  }
}

async function settledInOrder<T extends readonly Promise<unknown>[]>(calls: T): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const settled = await Promise.allSettled(calls);
  const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
  return settled.map((r) => (r as PromiseFulfilledResult<unknown>).value) as { -readonly [K in keyof T]: Awaited<T[K]> };
}
