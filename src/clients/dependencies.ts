import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../common/errors/api-error';
import type { AppConfig } from '../config/app-config';
import { Metrics } from '../observability/metrics';
import { type Answer, getJson, problemSlug } from './http';
import { ServiceTokenClient } from './service-token.client';

/**
 * The other services' published contracts this service calls, and nothing else
 * of theirs (contracts/calls.md, research R-404). Each refusal is mapped to the
 * reason the receptionist needs; no answer is `503`. Every method is called
 * before a transaction opens (001 FR-242).
 */

/** C8's answer, copied into the sale and never read again (007 contracts/purchasable-terms.md). */
export interface PurchasableTerms {
  readonly planId: string;
  readonly name: string;
  readonly description: string | null;
  readonly durationValue: number;
  readonly durationUnit: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  readonly basePrice: number;
  readonly offeredBranchIds: string[];
  readonly promotion: null | {
    readonly promotionId: string;
    readonly name: string;
    readonly code: string;
    readonly requirement: string | null;
    readonly discountType: 'PERCENTAGE' | 'FIXED';
    readonly discountValue: number;
  };
}

/** C6's answer (002 InternalConfigurationController). */
export interface OperatingConfiguration {
  readonly currency: string;
  readonly timezone: string;
  readonly enrollmentFee: number;
}

const tenantHeader = (tenantId: string) => ({ 'X-Virtue-Tenant-Id': tenantId });

@Injectable()
export class Dependencies {
  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly tokens: ServiceTokenClient,
    private readonly metrics: Metrics,
  ) {}

  private async get(dependency: 'people' | 'organization' | 'catalog', url: string, headers: Record<string, string>): Promise<Answer> {
    try {
      const answer = await getJson(url, {
        dependency,
        headers,
        timeoutMs: this.config.get('DEPENDENCY_TIMEOUT_MS', { infer: true }),
        retries: this.config.get('DEPENDENCY_RETRIES', { infer: true }),
      });
      this.metrics.call(dependency, answer.status === 200 ? 'ok' : 'refused');
      // A token we were refused is a fault of ours, not a fact about the record.
      if (answer.status === 401 || answer.status === 403 || answer.status === 400) throw ApiError.dependencyUnavailable();
      return answer;
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) this.metrics.call(dependency, 'unavailable');
      throw err;
    }
  }

  private async bearer(audience: string): Promise<Record<string, string>> {
    return { authorization: `Bearer ${await this.tokens.token(audience)}` };
  }

  /** People C2: the client exists in this gym and is active, else `422 client-not-active`. Returns the display name. */
  async activeClient(tenantId: string, clientId: string): Promise<{ displayName: string | null }> {
    const base = this.config.get('PEOPLE_BASE_URL', { infer: true });
    const a = await this.get('people', `${base}/internal/v1/clients/${encodeURIComponent(clientId)}/summary`, {
      ...(await this.bearer('people')),
      ...tenantHeader(tenantId),
    });
    if (a.status !== 200 || a.body.status !== 'ACTIVE') {
      throw ApiError.unprocessable('client-not-active', 'The client does not exist in this gym or is not active');
    }
    return { displayName: typeof a.body.displayName === 'string' ? a.body.displayName : null };
  }

  /** People C2 for a receipt: a client's or staff member's name, or null if People cannot say. Never throws. */
  async personName(tenantId: string, kind: 'clients' | 'staff', id: string): Promise<string | null> {
    try {
      const base = this.config.get('PEOPLE_BASE_URL', { infer: true });
      const a = await this.get('people', `${base}/internal/v1/${kind}/${encodeURIComponent(id)}/summary`, {
        ...(await this.bearer('people')),
        ...tenantHeader(tenantId),
      });
      return a.status === 200 && typeof a.body.displayName === 'string' ? a.body.displayName : null;
    } catch {
      return null;
    }
  }

  /** Organization C5 with the staff session forwarded: active in this gym, else `422 branch-not-active`. */
  async activeBranch(branchId: string, sessionToken: string): Promise<void> {
    const base = this.config.get('ORGANIZATION_BASE_URL', { infer: true });
    const a = await this.get('organization', `${base}/internal/v1/branches/${encodeURIComponent(branchId)}`, {
      authorization: `Bearer ${sessionToken}`,
    });
    if (a.status !== 200 || a.body.status !== 'ACTIVE') {
      throw ApiError.unprocessable('branch-not-active', 'The branch does not exist in this gym or is not active');
    }
  }

  /** Organization C6 with the staff session forwarded. */
  async configuration(sessionToken: string): Promise<OperatingConfiguration> {
    const base = this.config.get('ORGANIZATION_BASE_URL', { infer: true });
    const a = await this.get('organization', `${base}/internal/v1/configuration`, { authorization: `Bearer ${sessionToken}` });
    const { currency, timezone, enrollmentFee } = a.body;
    if (a.status !== 200 || typeof currency !== 'string' || typeof timezone !== 'string' || typeof enrollmentFee !== 'number') {
      throw ApiError.dependencyUnavailable();
    }
    return { currency, timezone, enrollmentFee };
  }

  /** Organization C18: the gym's display name for a receipt, or null. Never throws. */
  async gymName(tenantId: string): Promise<string | null> {
    try {
      const base = this.config.get('ORGANIZATION_BASE_URL', { infer: true });
      const a = await this.get('organization', `${base}/internal/v1/tenants/${encodeURIComponent(tenantId)}/identity`, await this.bearer('organization'));
      return a.status === 200 && typeof a.body.name === 'string' ? a.body.name : null;
    } catch {
      return null;
    }
  }

  /** Catalog C8 at `branchId`, now, with the client's code. Refusals pass through with Catalog's reason. */
  async terms(tenantId: string, planId: string, branchId: string, code: string | undefined, at: Date): Promise<PurchasableTerms> {
    const base = this.config.get('CATALOG_BASE_URL', { infer: true });
    const qs = new URLSearchParams({ branchId, at: at.toISOString(), ...(code ? { code } : {}) });
    const a = await this.get('catalog', `${base}/internal/v1/plans/${encodeURIComponent(planId)}/purchasable-terms?${qs}`, {
      ...(await this.bearer('catalog')),
      ...tenantHeader(tenantId),
    });
    if (a.status === 200) return a.body as unknown as PurchasableTerms;
    if (a.status === 404) throw ApiError.unprocessable('plan-not-found', 'The plan does not exist in this gym');
    const slug = problemSlug(a.body);
    if (a.status === 409 && slug === 'plan-archived') throw ApiError.conflict('plan-archived', 'The plan is archived');
    if (a.status === 409 && slug === 'not-offered-here') throw ApiError.conflict('not-offered-here', 'The plan is not offered at this branch');
    if (a.status === 422 && slug === 'invalid-code') throw ApiError.unprocessable('invalid-code', 'The promotion code is not valid for this plan today');
    throw ApiError.dependencyUnavailable();
  }

  /** Catalog C9, passed through for the sale form. */
  async branchPlans(tenantId: string, branchId: string, query: string): Promise<Record<string, unknown>> {
    const base = this.config.get('CATALOG_BASE_URL', { infer: true });
    const a = await this.get('catalog', `${base}/internal/v1/branches/${encodeURIComponent(branchId)}/plans${query}`, {
      ...(await this.bearer('catalog')),
      ...tenantHeader(tenantId),
    });
    if (a.status !== 200) throw ApiError.dependencyUnavailable();
    return a.body;
  }
}
