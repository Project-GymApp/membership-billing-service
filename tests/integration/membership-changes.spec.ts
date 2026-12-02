import { asOwner, outbox } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** US6, FR-008, FR-010, FR-012: staff manage access and end a membership. */
describe('changing a membership', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const get = (gym: Gym, id: string) => gym.call('GET', `/api/v1/memberships/${id}`);
  const setBranches = async (gym: Gym, id: string, branchIds: string[], etag?: string) =>
    gym.call('PUT', `/api/v1/memberships/${id}/branches`, { branchIds }, { 'If-Match': etag ?? (await get(gym, id)).etag! });
  const end = async (gym: Gym, id: string, reason?: string) =>
    gym.call('POST', `/api/v1/memberships/${id}/end`, reason === undefined ? {} : { reason }, { 'If-Match': (await get(gym, id)).etag! });

  describe('authorized branches', () => {
    it('sets any non-empty set of the gym\'s active branches, confirmed with Organization; the plan is untouched', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      const sur = gym.branch();
      service.deps.seen.length = 0;
      const res = await setBranches(gym, sold.membershipId, [sur]);
      expect(res.status).toBe(200);
      expect(res.body.authorizedBranchIds).toEqual([sur]);
      // Only the added branch was confirmed, with the staff session forwarded.
      const c5 = service.deps.seen.filter((s) => s.dependency === 'organization');
      expect(c5.map((s) => s.path)).toEqual([`/internal/v1/branches/${sur}`]);
      expect(c5[0].headers.authorization).toBe(`Bearer ${gym.token}`);
      expect(service.deps.plans.get(gym.planId)!.offeredBranchIds).toEqual([gym.branchId]);
      // Switched off, never deleted.
      expect(await asOwner('SELECT branch_id, active FROM membership_branches WHERE membership_id = $1 ORDER BY active', [sold.membershipId]))
        .toEqual([{ branch_id: gym.branchId, active: false }, { branch_id: sur, active: true }]);
      const [m] = await asOwner<{ branches_changed_by_staff_id: string }>('SELECT branches_changed_by_staff_id FROM memberships WHERE id = $1', [sold.membershipId]);
      expect(m.branches_changed_by_staff_id).toBe(gym.staffId);
      // Back again: the old row is switched on.
      expect((await setBranches(gym, sold.membershipId, [gym.branchId, sur])).body.authorizedBranchIds.sort()).toEqual([gym.branchId, sur].sort());
    });

    it('refuses an empty set, a closed or foreign branch; a branch since closed may stay', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      expect((await setBranches(gym, sold.membershipId, [])).status).toBe(400);
      const closed = await setBranches(gym, sold.membershipId, [gym.branchId, gym.branch('INACTIVE')]);
      expect([closed.status, closed.body.type]).toEqual([422, expect.stringMatching(/branch-not-active$/)]);
      const foreign = await setBranches(gym, sold.membershipId, [service.deps.branch('11111111-1111-4111-8111-111111111111')]);
      expect(foreign.status).toBe(422);
      service.deps.branches.get(gym.branchId)!.status = 'INACTIVE';
      const keep = await setBranches(gym, sold.membershipId, [gym.branchId, gym.branch()]);
      expect(keep.status).toBe(200);
    });

    it('needs If-Match and memberships.write; Organization down is 503', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      expect((await gym.call('PUT', `/api/v1/memberships/${sold.membershipId}/branches`, { branchIds: [gym.branchId] })).status).toBe(428);
      expect((await setBranches(gym, sold.membershipId, [gym.branchId], '"99"')).status).toBe(412);
      const reader = await gym.as(['memberships.read']);
      expect((await reader.call('PUT', `/api/v1/memberships/${sold.membershipId}/branches`, { branchIds: [gym.branchId] }, { 'If-Match': '"1"' })).status).toBe(403);
      service.deps.down.add('organization');
      try {
        expect((await setBranches(gym, sold.membershipId, [gym.branch()])).status).toBe(503);
      } finally {
        service.deps.down.clear();
      }
    });
  });

  describe('ending', () => {
    it('ends it now with reason and actor, announces it, keeps price and payment, and lets the client renew', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      const res = await end(gym, sold.membershipId, 'Se muda de ciudad');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'ENDED', endReason: 'Se muda de ciudad', finalPrice: 120000 });
      const [row] = await asOwner<{ ended_by_staff_id: string }>('SELECT ended_by_staff_id FROM memberships WHERE id = $1', [sold.membershipId]);
      expect(row.ended_by_staff_id).toBe(gym.staffId);
      expect((await outbox(gym.tenantId)).pop()).toMatchObject({
        eventType: 'billing.membership.ended', actorType: 'STAFF', actorStaffId: gym.staffId,
        payload: { membershipId: sold.membershipId, clientId: sold.clientId, reason: 'Se muda de ciudad' },
      });
      expect((await gym.call('GET', `/api/v1/payments/${sold.paymentId}`)).body.amount).toBe(170000);
      expect(await asOwner('SELECT 1 FROM expiry_schedule WHERE membership_id = $1 AND done_at IS NULL', [sold.membershipId])).toHaveLength(0);
      const renew = await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, payNow: { paymentMethodId: gym.methodId, amount: 120000 } });
      expect(renew.status).toBe(201);
    });

    it('without a reason is allowed; an ended or expired membership is read-only', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      expect((await end(gym, sold.membershipId)).body).toMatchObject({ status: 'ENDED', endReason: null });
      const twice = await end(gym, sold.membershipId);
      expect([twice.status, twice.body.type]).toEqual([409, expect.stringMatching(/membership-not-active$/)]);
      const branches = await setBranches(gym, sold.membershipId, [gym.branchId]);
      expect(branches.status).toBe(409);
    });
  });
});
