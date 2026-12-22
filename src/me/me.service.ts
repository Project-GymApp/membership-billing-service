import { Injectable } from '@nestjs/common';
import { ChargesService } from '../charges/charges.service';
import { OrganizationClient } from '../clients/organization.client';
import type { ClientSession } from '../common/interfaces/client-session.interface';
import { MembershipsService } from '../memberships/memberships.service';
import type { ClientMembership } from './interfaces/client-membership.interface';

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
