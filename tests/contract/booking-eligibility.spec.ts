import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** C33 for Scheduling (014): both shapes, isolation by gym, and the token and header cases. */
describe('C33 booking eligibility', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const SCOPE = 'billing:booking-eligibility';
  const ask = async (tenantId: string, clientId: string, opts: { scope?: string; sub?: string; aud?: string; tenant?: string | null } = {}) => {
    const token = await service.issuer.service({ scope: opts.scope ?? SCOPE, sub: opts.sub ?? 'scheduling', aud: opts.aud });
    const headers: Record<string, string> = opts.tenant === null ? {} : { 'X-Virtue-Tenant-Id': opts.tenant ?? tenantId };
    return service.call('GET', `/internal/v1/clients/${clientId}/booking-eligibility`, token, undefined, headers);
  };

  it('answers the active membership with its own branches and included activities', async () => {
    const gym = await Gym.ready(service);
    const a = await gym.enrolled();
    const yoga = randomUUID();
    await asOwner('INSERT INTO membership_included_activities (tenant_id, membership_id, activity_id) VALUES ($1, $2, $3)', [gym.tenantId, a.membershipId, yoga]);
    const [m] = await asOwner<{ ends_at: Date }>('SELECT ends_at FROM memberships WHERE id = $1', [a.membershipId]);

    const res = await ask(gym.tenantId, a.clientId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      active: true,
      membershipId: a.membershipId,
      endDate: m.ends_at.toISOString(),
      authorizedBranchIds: [gym.branchId],
      includedActivityIds: [yoga],
    });
  });

  it('answers active false for no active membership, an ended one, an unknown client and another gym', async () => {
    const gym = await Gym.ready(service);
    const none = { active: false, membershipId: null, endDate: null, authorizedBranchIds: [], includedActivityIds: [] };
    expect((await ask(gym.tenantId, randomUUID())).body).toEqual(none);

    const a = await gym.enrolled();
    const other = await Gym.ready(service);
    expect((await ask(other.tenantId, a.clientId)).body).toEqual(none);

    const m = await gym.call('GET', `/api/v1/memberships/${a.membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${a.membershipId}/end`, {}, { 'If-Match': m.etag! });
    expect((await ask(gym.tenantId, a.clientId)).body).toEqual(none);
  });

  it('refuses a missing or wrong token 401, another scope 403, and a missing gym header 400', async () => {
    const gym = await Gym.ready(service);
    const clientId = randomUUID();
    expect((await service.call('GET', `/internal/v1/clients/${clientId}/booking-eligibility`, undefined, undefined, { 'X-Virtue-Tenant-Id': gym.tenantId })).status).toBe(401);
    expect((await ask(gym.tenantId, clientId, { aud: 'people' })).status).toBe(401);
    expect((await ask(gym.tenantId, clientId, { scope: 'billing:client-memberships', sub: 'reporting' })).status).toBe(403);
    expect((await ask(gym.tenantId, clientId, { tenant: null })).status).toBe(400);
  });
});
