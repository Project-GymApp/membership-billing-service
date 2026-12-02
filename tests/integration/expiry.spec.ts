import { asOwner, outbox } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';
import { settle, waitFor } from '../support/wait';

/** US5, FR-011, FR-014, SC-007: memberships expire on their own, exactly once. */
describe('expiry', () => {
  let service: RunningService;
  // Instances in one process share the pool (src/database/db.ts): a second one is stopped only at the end.
  const others: RunningService[] = [];
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(async () => {
    for (const o of others) await o.stop();
    await service.stop();
  });

  /** As if the memberships' periods had ended `secondsAgo` ago. */
  async function runOut(ids: string[], secondsAgo = 1): Promise<void> {
    await asOwner(`UPDATE memberships SET starts_at = now() - interval '400 days', ends_at = now() - make_interval(secs => $2) WHERE id = ANY($1::uuid[])`, [ids, secondsAgo]);
    await asOwner('UPDATE expiry_schedule SET due_at = now() - make_interval(secs => $2) WHERE membership_id = ANY($1::uuid[])', [ids, secondsAgo]);
  }

  const status = async (id: string) => (await asOwner<{ status: string }>('SELECT status FROM memberships WHERE id = $1', [id]))[0].status;
  const expiredEvents = async (tenantId: string) => (await outbox(tenantId)).filter((e) => e.eventType === 'billing.membership.expired');

  it('expires a membership past its end within one interval, once, by the system, dated at its end', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    await runOut([sold.membershipId]);
    expect(await waitFor(async () => (await status(sold.membershipId)) === 'EXPIRED', 5000)).toBe(true);
    await settle(1500);
    const events = await expiredEvents(gym.tenantId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorType: 'SYSTEM', actorStaffId: null, payload: { membershipId: sold.membershipId, clientId: sold.clientId } });
    const [m] = await asOwner<{ ends_at: Date }>('SELECT ends_at FROM memberships WHERE id = $1', [sold.membershipId]);
    expect(events[0].occurredAt).toBe(m.ends_at.toISOString());
    expect(await asOwner('SELECT 1 FROM expiry_schedule WHERE membership_id = $1 AND done_at IS NOT NULL', [sold.membershipId])).toHaveLength(1);
    expect((await gym.call('GET', `/api/v1/clients/${sold.clientId}/memberships`)).body.active).toBeNull();
  });

  it('after a day of downtime, expires each once when sweepers return - even two at once', async () => {
    const gym = await Gym.ready(service);
    const sold = [await gym.enrolled(), await gym.enrolled(), await gym.enrolled()];
    await runOut(sold.map((s) => s.membershipId), 86_400);
    // A second instance sweeps at start, racing this suite's.
    others.push(await RunningService.start({ EXPIRY_INTERVAL_MS: '600000' }));
    expect(await waitFor(async () => (await Promise.all(sold.map((s) => status(s.membershipId)))).every((x) => x === 'EXPIRED'), 5000)).toBe(true);
    await settle(1500);
    expect(await expiredEvents(gym.tenantId)).toHaveLength(3);
  });

  it('never expires an ended membership', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const m = await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${sold.membershipId}/end`, {}, { 'If-Match': m.etag! });
    await runOut([sold.membershipId]);
    await settle(1500);
    expect(await status(sold.membershipId)).toBe('ENDED');
    expect(await expiredEvents(gym.tenantId)).toHaveLength(0);
  });

  it('readiness fails while a schedule row is overdue by more than 10 minutes', async () => {
    const gym = await Gym.ready(service);
    const ready = async () => (await fetch(`${await service.managementUrl()}/health/ready`)).status;
    const sold = await gym.enrolled();
    expect(await ready()).toBe(200);
    // A row overdue while its membership is still active - a stuck schedule, which no sweep may silently close.
    await asOwner(`UPDATE expiry_schedule SET due_at = now() - interval '11 minutes' WHERE membership_id = $1`, [sold.membershipId]);
    try {
      await settle(800);
      expect(await ready()).toBe(503);
    } finally {
      await asOwner(`UPDATE expiry_schedule SET due_at = now() + interval '30 days' WHERE membership_id = $1`, [sold.membershipId]);
    }
    expect(await ready()).toBe(200);
  });

  it('lists active memberships ending in a period, optionally at a branch (FR-014)', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const m = (await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`)).body;
    const end = Date.parse(m.endsAt);
    const q = (from: number, to: number, extra = '') =>
      gym.call('GET', `/api/v1/memberships?endingFrom=${new Date(from).toISOString()}&endingTo=${new Date(to).toISOString()}${extra}`);
    expect((await q(end - 1000, end + 1000)).body.items.map((x: { membershipId: string }) => x.membershipId)).toEqual([sold.membershipId]);
    expect((await q(end - 1000, end + 1000, `&branchId=${gym.branchId}`)).body.items).toHaveLength(1);
    expect((await q(end - 1000, end + 1000, `&branchId=${gym.branch()}`)).body.items).toHaveLength(0);
    expect((await q(end + 1, end + 1000)).body.items).toHaveLength(0);
  });
});
