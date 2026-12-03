import { outbox } from '../support/db';
import { Gym } from '../support/gym';
import { EventListener } from '../support/listener';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

/** US9, FR-039-FR-041, contracts/events.md: exactly the listed events, with their payloads and actors. */
describe('events', () => {
  let service: RunningService;
  let listener: EventListener;
  beforeAll(async () => {
    service = await RunningService.start();
    listener = await EventListener.open();
  });
  afterAll(async () => {
    await listener.close();
    await service.stop();
  });

  const PAYLOADS: Record<string, string[]> = {
    'billing.enrollment.completed': ['enrollmentId', 'clientId', 'branchId', 'membershipId'],
    'billing.membership.created': ['membershipId', 'clientId', 'planId', 'startsAt', 'endsAt', 'finalPrice'],
    'billing.membership.renewed': ['membershipId', 'clientId', 'planId', 'startsAt', 'endsAt', 'finalPrice', 'previousMembershipId'],
    'billing.membership.ended': ['membershipId', 'clientId', 'reason'],
    'billing.charge.created': ['chargeId', 'clientId', 'amount', 'origin', 'dueAt'],
    'billing.charge.settled': ['chargeId', 'paymentId', 'clientId'],
    'billing.charge.voided': ['chargeId', 'clientId', 'reason'],
    'billing.payment.registered': ['paymentId', 'clientId', 'amount', 'paymentMethodName', 'receiptNumber'],
  };

  it('publishes every flow\'s events on virtue.billing with 001\'s envelope, exact payloads, the staff actor and nulls for absent values', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const m = await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${sold.membershipId}/end`, {}, { 'If-Match': m.etag! });
    const pending = await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {} });
    await gym.call('POST', `/api/v1/charges/${pending.body.chargeId}/void`, { reason: 'no vuelve' });
    await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, payNow: { paymentMethodId: gym.methodId, amount: 120000 } });

    const written = await outbox(gym.tenantId);
    // Each drain takes what arrived since the last one: keep them all. The relay drains every
    // gym's backlog in order, and earlier suites may have left one.
    const got: Awaited<ReturnType<EventListener['drain']>> = [];
    const published = await waitFor(async () => {
      got.push(...(await listener.drain()).filter((e) => e.body.tenantId === gym.tenantId));
      return got.length >= written.length ? got : undefined;
    }, 90_000, 300);
    expect(published!.map((e) => e.routingKey).sort()).toEqual(written.map((e) => e.eventType).sort());

    for (const { routingKey, body } of published!) {
      expect(body).toMatchObject({ eventVersion: 1, tenantId: gym.tenantId, actorType: 'STAFF', actorStaffId: gym.staffId });
      expect(Object.keys(body.payload).sort()).toEqual([...PAYLOADS[routingKey]].sort());
    }
    const ended = published!.find((e) => e.routingKey === 'billing.membership.ended')!;
    expect(ended.body.payload.reason).toBeNull();
    expect(published!.filter((e) => e.routingKey === 'billing.membership.created')).toHaveLength(1);
  });

  it('a refused sale publishes nothing', async () => {
    const gym = await Gym.ready(service);
    await gym.enroll({ clientId: gym.client(), branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 1 });
    await gym.enroll({ clientId: gym.client('INACTIVE'), branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 });
    expect(await outbox(gym.tenantId)).toEqual([]);
  });
});
