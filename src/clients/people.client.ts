import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../common/errors/api-error';
import type { AppConfig } from '../config/app-config';
import { PersonSummaryDto } from './dto/person-summary.dto';
import { answerAs } from './http';
import { PeerCaller } from './peer-caller.service';
import { ServiceTokenClient } from './service-token.client';

/** People's client and staff summaries, with this service's own token. */
@Injectable()
export class PeopleClient {
  constructor(
    private readonly caller: PeerCaller,
    private readonly tokens: ServiceTokenClient,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /** The client exists in this gym and is active, else `422 client-not-active`. Returns the display name. */
  async activeClient(tenantId: string, clientId: string): Promise<{ displayName: string | null }> {
    const a = await this.summary(tenantId, 'clients', clientId);
    const client = a.status === 200 ? answerAs(PersonSummaryDto, a.body) : undefined;
    if (client?.status !== 'ACTIVE') {
      throw ApiError.unprocessable('client-not-active', 'The client does not exist in this gym or is not active');
    }
    return { displayName: client.displayName ?? null };
  }

  /** A client's or staff member's name for a receipt, or null if People cannot say. Never throws. */
  async personName(tenantId: string, kind: 'clients' | 'staff', id: string): Promise<string | null> {
    try {
      const a = await this.summary(tenantId, kind, id);
      return a.status === 200 ? (answerAs(PersonSummaryDto, a.body).displayName ?? null) : null;
    } catch {
      return null;
    }
  }

  private async summary(tenantId: string, kind: 'clients' | 'staff', id: string) {
    const base = this.config.get('PEOPLE_BASE_URL', { infer: true });
    return this.caller.get('people', `${base}/internal/v1/${kind}/${encodeURIComponent(id)}/summary`, {
      authorization: `Bearer ${await this.tokens.token('people')}`,
      'X-Virtue-Tenant-Id': tenantId,
    });
  }
}
