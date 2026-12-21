import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** 014 US6: a membership keeps the activities its plan included when it was sold (FR-032). */
describe('included activities are frozen at the sale', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const plan = (gym: Gym) => service.deps.plans.get(gym.planId)!;
  const eligibility = async (gym: Gym, clientId: string) =>
    (await gym.internal(`/internal/v1/clients/${clientId}/booking-eligibility`, 'billing:booking-eligibility')).body;

  it('sold with Yoga keeps Yoga after the plan drops it; a sale after that does not include it', async () => {
    const gym = await Gym.ready(service);
    const yoga = randomUUID();
    plan(gym).includedActivityIds = [yoga];
    const before = await gym.enrolled();
    plan(gym).includedActivityIds = [];
    const after = await gym.enrolled();

    expect(await eligibility(gym, before.clientId)).toMatchObject({ active: true, includedActivityIds: [yoga] });
    expect(await eligibility(gym, after.clientId)).toMatchObject({ active: true, includedActivityIds: [] });
  });

  it("a renewal takes the plan's set at renewal and leaves the ended membership's own", async () => {
    const gym = await Gym.ready(service);
    const [yoga, spinning] = [randomUUID(), randomUUID()];
    plan(gym).includedActivityIds = [yoga];
    const sold = await gym.enrolled();
    const m = await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${sold.membershipId}/end`, {}, { 'If-Match': m.etag! });

    plan(gym).includedActivityIds = [spinning];
    const renewed = await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, payNow: { paymentMethodId: gym.methodId, amount: 120000 } });
    expect(renewed.status).toBe(201);
    expect(await eligibility(gym, sold.clientId)).toMatchObject({ active: true, includedActivityIds: [spinning] });
    expect(await asOwner('SELECT activity_id FROM membership_included_activities WHERE membership_id = $1', [sold.membershipId])).toEqual([{ activity_id: yoga }]);
  });
});
