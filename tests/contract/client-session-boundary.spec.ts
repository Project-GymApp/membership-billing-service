import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RunningService } from '../support/service';

const doc = readFileSync(join(__dirname, '..', '..', 'openapi', 'billing.yaml'), 'utf8');

function documented(): string[] {
  const paths = doc.slice(doc.indexOf('\npaths:'), doc.indexOf('\ncomponents:'));
  const routes: string[] = [];
  let current = '';
  for (const line of paths.split('\n')) {
    const path = /^ {2}(\/\S+):$/.exec(line);
    if (path) current = path[1];
    const method = /^ {4}(get|post|put|patch|delete):/.exec(line);
    if (method) routes.push(`${method[1]} ${current}`);
  }
  return routes.filter((r) => r.includes(' /api/v1/'));
}

const ofClients = (route: string) => route.includes(' /api/v1/me/');

describe('contract: a client session stops at the staff boundary, and a staff session at the client one (013 R-902, 017 FR-034)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const answers = async (routes: string[], token: string) => {
    expect(routes.length).toBeGreaterThan(3);
    for (const route of routes) {
      const [method, path] = route.split(' ');
      const res = await service.call(method.toUpperCase(), path.replace(/\{[^}]+\}/g, randomUUID()), token, method === 'get' ? undefined : {});
      expect(`${route} ${res.status}`).toBe(`${route} 401`);
    }
  };

  it('every staff route answers 401 to a client', async () => {
    await answers(documented().filter((r) => !ofClients(r)), await service.issuer.clientSession(randomUUID(), randomUUID()));
  });

  it('every client route answers 401 to staff, whatever they may do', async () => {
    await answers(documented().filter(ofClients), await service.issuer.session(randomUUID()));
  });
});
