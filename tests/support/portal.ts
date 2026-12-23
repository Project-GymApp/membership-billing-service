import { randomUUID } from 'node:crypto';
import { asOwner } from './db';
import type { Gym } from './gym';

export class Portal {
  private constructor(readonly gym: Gym, readonly clientId: string, private readonly token: string) {}

  static async of(gym: Gym, clientId: string = gym.client()): Promise<Portal> {
    return new Portal(gym, clientId, await gym.service.issuer.clientSession(gym.tenantId, clientId));
  }

  call(method: string, path: string, body?: unknown) {
    return this.gym.service.call(method, path, this.token, body);
  }

  figures(planId = this.gym.planId, branchId = this.gym.branchId) {
    return this.call('GET', `/api/v1/me/order/figures?planId=${planId}&branchId=${branchId}`);
  }

  place(total: number, planId = this.gym.planId, branchId = this.gym.branchId) {
    return this.call('POST', '/api/v1/me/order', { planId, branchId, total });
  }

  async ordered(total = 170000, planId = this.gym.planId, branchId = this.gym.branchId): Promise<string> {
    const res = await this.place(total, planId, branchId);
    if (res.status !== 201) throw new Error(`not ordered: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.orderId as string;
  }

  async order() {
    return (await this.call('GET', '/api/v1/me/order')).body.order;
  }

  drop() {
    return this.call('DELETE', '/api/v1/me/order');
  }
}

export class PaymentPart {
  constructor(private readonly gym: Gym) {}

  async call(method: string, path: string, body?: unknown, scope = 'billing:order-read billing:payment-announce billing:gym-connect', tenantId = this.gym.tenantId) {
    const token = await this.gym.service.issuer.service({ scope, sub: 'payments' });
    return this.gym.service.call(method, path, token, body, { 'X-Virtue-Tenant-Id': tenantId });
  }

  read(orderId: string) {
    return this.call('GET', `/internal/v1/orders/${orderId}`);
  }

  announce(orderId: string, state: 'STARTED' | 'APPROVED' | 'ENDED', extra: Record<string, unknown> & { reference?: string } = {}) {
    const { reference = `ref-${orderId}`, ...rest } = extra;
    return this.call('PUT', `/internal/v1/orders/${orderId}/payments/${reference}`, { state, amount: 170000, currency: 'COP', means: 'Nequi', ...rest });
  }

  connect(payUrl = 'https://pagos.example/pagar', connected = true) {
    return this.call('PUT', '/internal/v1/online-payment', { connected, payUrl });
  }

  async paid(orderId: string, amount = 170000, reference: string = randomUUID()) {
    await this.announce(orderId, 'STARTED', { amount, reference });
    return this.announce(orderId, 'APPROVED', { amount, reference });
  }
}

export async function age(orderId: string, hours: number): Promise<void> {
  await asOwner(`UPDATE orders SET created_at = created_at - $2 * interval '1 hour', holds_until = holds_until - $2 * interval '1 hour',
                                    settled_at = settled_at - $2 * interval '1 hour' WHERE id = $1`, [orderId, hours]);
  await asOwner(`UPDATE online_payments SET created_at = created_at - $2 * interval '1 hour', started_at = started_at - $2 * interval '1 hour',
                                             approved_at = approved_at - $2 * interval '1 hour', ended_at = ended_at - $2 * interval '1 hour' WHERE order_id = $1`, [orderId, hours]);
}

export const slug = (res: { body: { type?: string } }): string | undefined => res.body?.type?.split('/').pop();
