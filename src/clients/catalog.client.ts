import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../common/errors/api-error';
import type { AppConfig } from '../config/app-config';
import { PurchasableTermsDto } from './dto/purchasable-terms.dto';
import { problemSlug, readAs } from './http';
import type { Answer } from './interfaces/answer.interface';
import type { PurchasableTerms } from './interfaces/purchasable-terms.interface';
import { PeerCaller } from './peer-caller.service';
import { ServiceTokenClient } from './service-token.client';

/** Catalog's sale terms and a branch's offer, with this service's own token. */
@Injectable()
export class CatalogClient {
  constructor(
    private readonly caller: PeerCaller,
    private readonly tokens: ServiceTokenClient,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /** The plan's terms at `branchId`, now, with the client's code. Refusals pass through with Catalog's reason. */
  async terms(tenantId: string, planId: string, branchId: string, code: string | undefined, at: Date): Promise<PurchasableTerms> {
    const qs = new URLSearchParams({ branchId, at: at.toISOString(), ...(code ? { code } : {}) });
    const a = await this.get(tenantId, `/internal/v1/plans/${encodeURIComponent(planId)}/purchasable-terms?${qs}`);
    if (a.status === 200) {
      // Terms that cannot be read are Catalog failing.
      const terms = readAs(PurchasableTermsDto, a.body);
      if (!terms) throw ApiError.dependencyUnavailable();
      return terms;
    }
    if (a.status === 404) throw ApiError.unprocessable('plan-not-found', 'The plan does not exist in this gym');
    const slug = problemSlug(a.body);
    if (a.status === 409 && slug === 'plan-archived') throw ApiError.conflict('plan-archived', 'The plan is archived');
    if (a.status === 409 && slug === 'not-offered-here') throw ApiError.conflict('not-offered-here', 'The plan is not offered at this branch');
    if (a.status === 422 && slug === 'invalid-code') throw ApiError.unprocessable('invalid-code', 'The promotion code is not valid for this plan today');
    throw ApiError.dependencyUnavailable();
  }

  /** A branch's offer, passed through for the sale form. */
  async branchPlans(tenantId: string, branchId: string, query: string): Promise<Record<string, unknown>> {
    const a = await this.get(tenantId, `/internal/v1/branches/${encodeURIComponent(branchId)}/plans${query}`);
    if (a.status !== 200) throw ApiError.dependencyUnavailable();
    return a.body;
  }

  private async get(tenantId: string, path: string): Promise<Answer> {
    return this.caller.get('catalog', `${this.config.get('CATALOG_BASE_URL', { infer: true })}${path}`, {
      authorization: `Bearer ${await this.tokens.token('catalog')}`,
      'X-Virtue-Tenant-Id': tenantId,
    });
  }
}
