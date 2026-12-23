import { shutdown } from '../../src/app';
import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { PaymentPart, Portal, age } from '../support/portal';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

describe('from the approval to the sale (017 R-1321)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start({ COMPLETION_INTERVAL_MS: '200' })));
  afterAll(() => service.stop());
  afterEach(() => service.deps.down.clear());

  const dueNow = (clientId: string) => asOwner(
    `UPDATE online_payment_work SET next_attempt_at = now() WHERE online_payment_id IN
       (SELECT p.id FROM online_payments p JOIN orders o ON o.id = p.order_id WHERE o.client_id = $1)`, [clientId]);
  const work = (clientId: string) => asOwner<{ attempts: number; pause: number; done: boolean }>(
    `SELECT w.attempts, extract(epoch FROM w.next_attempt_at - now())::float AS pause, w.done_at IS NOT NULL AS done
       FROM online_payment_work w JOIN online_payments p ON p.id = w.online_payment_id JOIN orders o ON o.id = p.order_id WHERE o.client_id = $1`, [clientId]);

  it('with People down the approval is kept, and it sells by itself when People returns', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    service.deps.down.add('people');
    const kept = await new PaymentPart(gym).paid(orderId);
    expect([kept.status, kept.body]).toEqual([200, { state: 'APPROVED', outcome: null, reason: null }]);
    expect((await portal.order()).status).toBe('COMPLETING');
    expect((await portal.drop()).status).toBe(409);
    expect((await portal.call('GET', '/api/v1/me/membership')).body.active).toBeNull();

    await dueNow(portal.clientId);
    await waitFor(async () => (await work(portal.clientId))[0].attempts > 0);
    const [first] = await work(portal.clientId);
    expect(first.pause).toBeGreaterThan(1);
    expect(first.pause).toBeLessThanOrEqual(5);

    service.deps.down.delete('people');
    await dueNow(portal.clientId);
    expect(await waitFor(async () => (await portal.order()).status === 'SOLD')).toBe(true);
    expect((await work(portal.clientId))[0].done).toBe(true);
  });

  it('the pause grows up to five minutes and it never gives up', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    service.deps.down.add('people');
    await new PaymentPart(gym).paid(orderId);
    await asOwner(`UPDATE online_payment_work SET attempts = 500, next_attempt_at = now() WHERE online_payment_id IN (SELECT id FROM online_payments WHERE order_id = $1)`, [orderId]);
    await waitFor(async () => (await work(portal.clientId))[0].attempts > 500);
    const [row] = await work(portal.clientId);
    expect(row.pause).toBeGreaterThan(280);
    expect(row.pause).toBeLessThanOrEqual(300);
    service.deps.down.delete('people');
    await dueNow(portal.clientId);
    expect(await waitFor(async () => (await portal.order()).status === 'SOLD')).toBe(true);
  });

  it('another process completes what one that stopped had kept', async () => {
    const first = await RunningService.start({ COMPLETION_INTERVAL_MS: '3600000' });
    const gym = await Gym.ready(first);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    first.deps.down.add('people');
    expect((await new PaymentPart(gym).paid(orderId)).body.outcome).toBeNull();
    await shutdown(first.core, first.listeners);
    service.deps.clients.set(portal.clientId, { tenantId: gym.tenantId, status: 'ACTIVE', displayName: 'Marta' });
    await dueNow(portal.clientId);
    expect(await waitFor(async () => (await asOwner('SELECT 1 FROM memberships WHERE order_id = $1', [orderId])).length === 1)).toBe(true);
    await first.deps.stop();
    await first.issuer.stop();
  });

  it('72 hours without an answer free the order, and a later approval is still honoured', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const payments = new PaymentPart(gym);
    const old = await portal.ordered();
    await payments.announce(old, 'STARTED');
    await age(old, 71);
    expect((await portal.order()).status).toBe('PAYING');
    await age(old, 2);
    expect(await portal.order()).toBeNull();
    const next = await portal.ordered();
    expect(next).not.toBe(old);
    expect((await payments.announce(old, 'APPROVED')).body.outcome).toBe('SOLD');
    expect(await portal.order()).toMatchObject({ orderId: old, status: 'SOLD' });
    expect(await asOwner('SELECT state, close_reason FROM orders WHERE id = $1', [next])).toEqual([{ state: 'CLOSED', close_reason: 'REPLACED' }]);
  });

  it('counts how long each approval took to become a sale', async () => {
    const text = await (await fetch(`${await service.managementUrl()}/metrics`)).text();
    expect(text).toMatch(/billing_online_payment_completion_seconds_count\{outcome="sold"\} [1-9]/);
  });
});
