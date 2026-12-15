import { Injectable } from '@nestjs/common';
import { ChargesService } from '../charges/charges.service';
import { OrganizationClient } from '../clients/organization.client';
import type { ClientSession } from '../common/interfaces/client-session.interface';
import { MembershipsService } from '../memberships/memberships.service';
import type { ClientMembership } from './interfaces/client-membership.interface';

/**
 * A client's own memberships, charges and payments (013 US2): the staff
 * queries, with the client taken from the session and nowhere else (FR-041).
 * Every figure is the one recorded at sale (FR-113, SC-007).
 */
@Injectable()
export class MeService {
  constructor(
    private readonly memberships: MembershipsService,
    private readonly charges: ChargesService,
    private readonly organization: OrganizationClient,
  ) {}

  async membership(c: ClientSession): Promise<ClientMembership> {
    const { active, items } = await this.memberships.forClient(c, c.clientId);
    const ended = active ? undefined : items.find((m) => m.status !== 'ACTIVE' || Date.parse(m.endsAt) <= Date.now());
    const lastEnded = ended ? { planName: ended.plan.name, endedAt: ended.endedAt ?? ended.endsAt } : null;
    if (!active) return { active: null, lastEnded };
    const names = await this.organization.branchNames(c.tenantId);
    return { active: { ...active, branches: active.authorizedBranchIds.map((id) => ({ id, name: names.get(id) ?? null })) }, lastEnded };
  }

  /** ponytail: every membership at once; a client has few. Page like payments if that changes. */
  async history(c: ClientSession) {
    return { items: (await this.memberships.forClient(c, c.clientId)).items };
  }

  outstanding(c: ClientSession) {
    return this.charges.charges(c, { clientId: c.clientId, status: 'PENDING', limit: 200 });
  }

  payments(c: ClientSession, cursor?: string) {
    return this.charges.payments(c, { clientId: c.clientId, cursor });
  }
}
