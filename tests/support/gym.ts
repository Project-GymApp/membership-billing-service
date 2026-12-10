import { randomUUID } from 'node:crypto';
import type { PlanSpec } from './dependencies';
import type { RunningService } from './service';
import { ALL_PERMS } from './tokens';

/**
 * A gym with an owner's session, a configuration (COP, Bogota, fee 50000), an
 * open branch, a plan "Mensual Full" (1 MONTH, 120000) offered there with the
 * code ESTUDIANTES (20%), and a payment method once `ready()` has run.
 */
export class Gym {
  readonly tenantId = randomUUID();
  readonly staffId = randomUUID();
  token = '';
  branchId = '';
  planId = '';
  methodId = '';
  /** Quotes already given, by key and sale, so a retry under one key cites the same quote. */
  private readonly quotes = new Map<string, ReturnType<RunningService['call']>>();

  private constructor(readonly service: RunningService) {}

  static async open(service: RunningService, perms: string[] = ALL_PERMS): Promise<Gym> {
    const gym = new Gym(service);
    gym.token = await service.issuer.session(gym.tenantId, perms, gym.staffId);
    service.deps.configure(gym.tenantId);
    service.deps.gyms.set(gym.tenantId, 'Gimnasio Norte');
    service.deps.staff.set(gym.staffId, { tenantId: gym.tenantId, displayName: 'Laura Recepción' });
    gym.branchId = gym.branch();
    gym.planId = gym.plan({ offeredBranchIds: [gym.branchId], promotions: { ESTUDIANTES: { discountType: 'PERCENTAGE', discountValue: 20 } } });
    return gym;
  }

  /** Open, with a payment method "Efectivo" (needs `payment_methods.write`). */
  static async ready(service: RunningService): Promise<Gym> {
    const gym = await Gym.open(service);
    gym.methodId = (await gym.method('Efectivo')).paymentMethodId;
    return gym;
  }

  async as(perms: string[]): Promise<Gym> {
    const other = Object.create(this) as Gym;
    other.token = await this.service.issuer.session(this.tenantId, perms, this.staffId);
    return other;
  }

  client(status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE'): string {
    return this.service.deps.client(this.tenantId, status);
  }

  branch(status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE'): string {
    return this.service.deps.branch(this.tenantId, status);
  }

  plan(spec: PlanSpec): string {
    return this.service.deps.plan(this.tenantId, spec);
  }

  call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return this.service.call(method, path, this.token, body, headers);
  }

  async method(name: string, displayOrder?: number) {
    const res = await this.call('POST', '/api/v1/payment-methods', { name, ...(displayOrder !== undefined ? { displayOrder } : {}) });
    if (res.status !== 201) throw new Error(`payment method not created: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { paymentMethodId: string; version: number; name: string; status: string };
  }

  /** POST /quotes: records a quote; asserts 201. */
  async quote(kind: 'ENROLLMENT' | 'RENEWAL', sale: { clientId: string; branchId?: string; planId?: string; code?: string }) {
    const res = await this.call('POST', '/api/v1/quotes', { kind, branchId: this.branchId, planId: this.planId, ...sale });
    if (res.status !== 201) throw new Error(`not quoted: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { quoteId: string; expiresAt: string; total: number; finalPrice: number; enrollmentFee: number };
  }

  /**
   * POST /enrollments with a fresh key unless one is given. A body naming the
   * sale (clientId, branchId, planId, code) is quoted first, as the front desk
   * does on going to charge, and the sale cites the quote; a refused quote is
   * the answer. One key and one sale cite one quote, so a retry is the same request.
   */
  enroll(body: Record<string, unknown>, key: string = randomUUID()) {
    return this.sell('ENROLLMENT', '/api/v1/enrollments', body, key);
  }

  private async sell(kind: 'ENROLLMENT' | 'RENEWAL', path: string, body: Record<string, unknown>, key: string) {
    const headers = { 'Idempotency-Key': key };
    if (!('clientId' in body)) return this.call('POST', path, body, headers);
    const { clientId, branchId, planId, code, ...rest } = body;
    const sale = { kind, clientId, branchId, planId, ...(code !== undefined ? { code } : {}) };
    const id = `${key} ${JSON.stringify(sale)}`;
    const quoted = this.quotes.get(id) ?? this.call('POST', '/api/v1/quotes', sale);
    this.quotes.set(id, quoted);
    const res = await quoted;
    if (res.status !== 201) {
      this.quotes.delete(id);
      return res;
    }
    return this.call('POST', path, { quoteId: res.body.quoteId, ...rest }, headers);
  }

  /** Enrolls a new active client with the full figures (170000: the fee and the plan, no code); asserts 201. */
  async enrolled(overrides: Record<string, unknown> = {}) {
    const clientId = this.client();
    const res = await this.enroll({ clientId, branchId: this.branchId, planId: this.planId, paymentMethodId: this.methodId, amount: 170000, ...overrides });
    if (res.status !== 201) throw new Error(`not enrolled: ${res.status} ${JSON.stringify(res.body)}`);
    return { clientId, ...(res.body as { enrollmentId: string; membershipId: string; paymentId: string; receiptNumber: number }) };
  }

  /** POST /renewals; a body naming the sale is quoted first, as for `enroll`. */
  renew(body: Record<string, unknown>, key: string = randomUUID()) {
    return this.sell('RENEWAL', '/api/v1/renewals', body, key);
  }

  pay(body: Record<string, unknown>, key: string = randomUUID()) {
    return this.call('POST', '/api/v1/payments', body, { 'Idempotency-Key': key });
  }

  /** As Reporting would call the internal routes. */
  async internal(path: string, scope?: string) {
    const token = await this.service.issuer.service(scope ? { scope } : {});
    return this.service.call('GET', path, token, undefined, { 'X-Virtue-Tenant-Id': this.tenantId });
  }
}
