import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { decodeJwt } from 'jose';

/**
 * Stand-ins for the services this one calls, on one
 * local port under three prefixes - `/people`, `/organization`, `/catalog` -
 * each answering like the real one: People and Catalog only with a
 * service token for their audience and the gym in `X-Virtue-Tenant-Id`;
 * Organization's branches and configuration only with a forwarded staff
 * session, taking the gym from it; the gym's identity with a service token.
 * Another gym's record is a 404.
 *
 * A test sets the world (`client()`, `branch()`, `plan()`...) and failures
 * (`down`, `delayMs`), and reads what was asked (`seen`).
 */
export type Dependency = 'people' | 'organization' | 'catalog';

export interface PlanSpec {
  name?: string;
  description?: string | null;
  durationValue?: number;
  durationUnit?: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  basePrice?: number;
  offeredBranchIds: string[];
  includedActivityIds?: string[];
  archived?: boolean;
  promotions?: Record<string, { discountType: 'PERCENTAGE' | 'FIXED'; discountValue: number; name?: string; requirement?: string | null }>;
}

interface Plan extends Required<Omit<PlanSpec, 'promotions'>> {
  tenantId: string;
  promotions: Map<string, { promotionId: string; name: string; code: string; requirement: string | null; discountType: 'PERCENTAGE' | 'FIXED'; discountValue: number }>;
}

export interface Seen {
  readonly dependency: Dependency;
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | undefined>;
}

export class FakeDependencies {
  private server?: Server;
  port = 0;
  readonly down = new Set<Dependency>();
  delayMs = 0;
  /** Extra delay for one dependency, to make the others answer first. */
  readonly slow = new Map<Dependency, number>();
  readonly seen: Seen[] = [];

  readonly clients = new Map<string, { tenantId: string; status: 'ACTIVE' | 'INACTIVE'; displayName: string }>();
  readonly staff = new Map<string, { tenantId: string; displayName: string }>();
  readonly branches = new Map<string, { tenantId: string; status: 'ACTIVE' | 'INACTIVE' }>();
  readonly configurations = new Map<string, { currency: string; timezone: string; enrollmentFee: number }>();
  readonly gyms = new Map<string, string>();
  readonly plans = new Map<string, Plan>();

  static async start(): Promise<FakeDependencies> {
    const f = new FakeDependencies();
    await f.up();
    return f;
  }

  url(dependency: Dependency): string {
    return `http://127.0.0.1:${this.port}/${dependency}`;
  }

  client(tenantId: string, status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE', displayName = 'Ana Ruiz'): string {
    const id = randomUUID();
    this.clients.set(id, { tenantId, status, displayName });
    return id;
  }

  branch(tenantId: string, status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE'): string {
    const id = randomUUID();
    this.branches.set(id, { tenantId, status });
    return id;
  }

  configure(tenantId: string, c: Partial<{ currency: string; timezone: string; enrollmentFee: number }> = {}): void {
    this.configurations.set(tenantId, { currency: 'COP', timezone: 'America/Bogota', enrollmentFee: 50000, ...this.configurations.get(tenantId), ...c });
  }

  plan(tenantId: string, spec: PlanSpec): string {
    const id = randomUUID();
    const promotions = new Map(Object.entries(spec.promotions ?? {}).map(([code, p]) => [code.toUpperCase(), {
      promotionId: randomUUID(), name: p.name ?? code, code: code.toUpperCase(), requirement: p.requirement ?? null,
      discountType: p.discountType, discountValue: p.discountValue,
    }]));
    this.plans.set(id, {
      tenantId, name: spec.name ?? 'Mensual Full', description: spec.description ?? null, durationValue: spec.durationValue ?? 1,
      durationUnit: spec.durationUnit ?? 'MONTH', basePrice: spec.basePrice ?? 120000, offeredBranchIds: spec.offeredBranchIds, includedActivityIds: spec.includedActivityIds ?? [],
      archived: spec.archived ?? false, promotions,
    });
    return id;
  }

  async up(): Promise<void> {
    const server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => server.listen(this.port, '127.0.0.1', resolve));
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = undefined;
    if (s) await new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()); });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const [, dependency, ...rest] = url.pathname.split('/');
    const path = '/' + rest.join('/');
    const dep = dependency as Dependency;
    this.seen.push({ dependency: dep, method: req.method ?? 'GET', path: url.pathname.slice(dependency.length + 1) + url.search, headers: {
      authorization: req.headers.authorization, 'x-virtue-tenant-id': req.headers['x-virtue-tenant-id'] as string | undefined, traceparent: req.headers.traceparent as string | undefined,
    } });
    if (this.down.has(dep)) return void req.socket.destroy();
    const delay = this.delayMs + (this.slow.get(dep) ?? 0);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const json = (status: number, body?: unknown) =>
      void res.writeHead(status, { 'content-type': body && status >= 400 ? 'application/problem+json' : 'application/json' }).end(body === undefined ? '' : JSON.stringify(body));
    const problem = (status: number, slug: string) => json(status, { type: `https://virtue.app/errors/${slug}`, title: slug, status });

    const claims = bearer(req);
    const service = (aud: string, scope: string) =>
      claims?.token_use === 'service' && claims.aud === aud && typeof claims.scope === 'string' && claims.scope.split(' ').includes(scope);
    const headerTenant = req.headers['x-virtue-tenant-id'] as string | undefined;

    if (dep === 'people') {
      if (!service('people', 'people:person-summary')) return json(401);
      if (!headerTenant) return json(400);
      const m = /^\/internal\/v1\/(clients|staff)\/([^/]+)\/summary$/.exec(path);
      if (m?.[1] === 'clients') {
        const c = this.clients.get(m[2]);
        if (!c || c.tenantId !== headerTenant) return json(404);
        return json(200, { clientId: m[2], userId: randomUUID(), displayName: c.displayName, status: c.status, mainBranchId: null });
      }
      if (m?.[1] === 'staff') {
        const s = this.staff.get(m[2]);
        if (!s || s.tenantId !== headerTenant) return json(404);
        return json(200, { staffId: m[2], userId: randomUUID(), displayName: s.displayName, status: 'ACTIVE', mainBranchId: null, positionName: 'Recepcionista' });
      }
      return json(404);
    }

    if (dep === 'organization') {
      const identity = /^\/internal\/v1\/tenants\/([^/]+)\/identity$/.exec(path);
      if (identity) {
        if (!service('organization', 'organization:tenant-identity')) return json(401);
        const name = this.gyms.get(identity[1]);
        return name ? json(200, { tenantId: identity[1], name, slug: 'gym' }) : json(404);
      }
      if (path === '/internal/v1/branches') {
        if (!service('organization', 'organization:branches-list')) return json(401);
        const items = [...this.branches.entries()].filter(([, b]) => b.tenantId === headerTenant).map(([branchId]) => ({ branchId, name: 'Sede Norte', status: 'ACTIVE' }));
        return json(200, { items, nextCursor: null });
      }
      const tenant = claims && claims.token_use === undefined ? claims.tenant : undefined;
      if (typeof tenant !== 'string') return json(401);
      if (path === '/internal/v1/configuration') {
        const c = this.configurations.get(tenant);
        return c ? json(200, c) : json(404);
      }
      const b = /^\/internal\/v1\/branches\/([^/]+)$/.exec(path);
      const branch = b ? this.branches.get(b[1]) : undefined;
      if (!branch || branch.tenantId !== tenant) return json(404);
      return json(200, { branchId: b![1], name: 'Sede', status: branch.status, city: 'Bogota' });
    }

    if (dep === 'catalog') {
      const terms = /^\/internal\/v1\/plans\/([^/]+)\/purchasable-terms$/.exec(path);
      if (terms) {
        if (!service('catalog', 'catalog:purchasable-terms')) return json(401);
        const plan = this.plans.get(terms[1]);
        if (!plan || plan.tenantId !== headerTenant) return json(404);
        if (plan.archived) return problem(409, 'plan-archived');
        if (!plan.offeredBranchIds.includes(url.searchParams.get('branchId') ?? '')) return problem(409, 'not-offered-here');
        const code = url.searchParams.get('code')?.trim().toUpperCase();
        const promotion = code ? plan.promotions.get(code) : null;
        if (code && !promotion) return problem(422, 'invalid-code');
        return json(200, {
          planId: terms[1], name: plan.name, description: plan.description, durationValue: plan.durationValue,
          durationUnit: plan.durationUnit, basePrice: plan.basePrice, offeredBranchIds: plan.offeredBranchIds, includedActivityIds: plan.includedActivityIds, promotion: promotion ?? null,
        });
      }
      const list = /^\/internal\/v1\/branches\/([^/]+)\/plans$/.exec(path);
      if (list) {
        if (!service('catalog', 'catalog:branch-plans')) return json(401);
        const items = [...this.plans.entries()]
          .filter(([, p]) => p.tenantId === headerTenant && !p.archived && p.offeredBranchIds.includes(list[1]))
          .map(([planId, p]) => ({ planId, name: p.name, basePrice: p.basePrice, durationValue: p.durationValue, durationUnit: p.durationUnit }));
        return json(200, { items, nextCursor: null });
      }
    }
    return json(404);
  }
}

function bearer(req: IncomingMessage): Record<string, unknown> | undefined {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  try {
    return token ? (decodeJwt(token) as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
