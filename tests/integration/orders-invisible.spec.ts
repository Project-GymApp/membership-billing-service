import { Gym } from '../support/gym';
import { PaymentPart, Portal, age } from '../support/portal';
import { RunningService } from '../support/service';

const EVER = 'from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z';
const SCOPES = 'billing:client-memberships billing:expiring-memberships billing:payments billing:enrollments billing:movements billing:booking-eligibility';

describe('an order is not a charge, a debt, a membership or an enrollment (017 FR-022)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('changes no list, summary or report, whatever state it is in', async () => {
    const gym = await Gym.ready(service);
    const { clientId: enrolled } = await gym.enrolled();
    const portals = await Promise.all(Array.from({ length: 6 }, () => Portal.of(gym)));
    const everything = async () => {
      const staff = ['/api/v1/payments', '/api/v1/charges', '/api/v1/charges?overdueOnly=true', '/api/v1/memberships?endingFrom=2000-01-01T00:00:00Z&endingTo=2100-01-01T00:00:00Z',
        ...[enrolled, ...portals.map((p) => p.clientId)].flatMap((id) => ['memberships', 'charges', 'payments'].map((what) => `/api/v1/clients/${id}/${what}`))];
      const internal = [`/internal/v1/payments?${EVER}`, '/internal/v1/charges/outstanding', `/internal/v1/revenue/summary?${EVER}&groupBy=method`,
        `/internal/v1/enrollments?${EVER}`, `/internal/v1/memberships/movements?${EVER}`, `/internal/v1/memberships/expiring?${EVER}`,
        ...portals.map((p) => `/internal/v1/clients/${p.clientId}/booking-eligibility`)];
      const answers = [];
      for (const path of staff) answers.push([path, await gym.call('GET', path)]);
      for (const path of internal) answers.push([path, await gym.internal(path, SCOPES)]);
      return answers;
    };
    const before = await everything();
    expect(before.filter(([, r]) => (r as { status: number }).status !== 200)).toEqual([]);

    const [open, paying, dropped, expired, kept, completing] = portals;
    const payments = new PaymentPart(gym);
    await open.ordered();
    await payments.announce(await paying.ordered(), 'STARTED');
    await dropped.ordered();
    await dropped.drop();
    await age(await expired.ordered(), 30);
    await payments.paid(await kept.ordered(), 1000);
    const waiting = await completing.ordered();
    service.deps.down.add('people');
    try {
      await payments.paid(waiting);
      const states = await Promise.all(portals.map(async (p) => (await p.order())?.status ?? null));
      expect(states).toEqual(['OPEN', 'PAYING', null, null, 'NOT_SOLD', 'COMPLETING']);
      expect(await everything()).toEqual(before);
    } finally {
      service.deps.down.delete('people');
    }
  });
});
