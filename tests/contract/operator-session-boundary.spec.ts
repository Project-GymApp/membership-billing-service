import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RunningService } from '../support/service';

/**
 * 015 FR-023: an operator of Virtue is nobody in a gym. Their token is refused
 * with 401 on every route for staff, clients and services. The document lists
 * every served route (openapi-conformance), so one added later is covered too.
 */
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
  return routes.filter((r) => / \/(api|internal)\/v1\//.test(r));
}

describe('contract: an operator of Virtue enters no gym (015 FR-023)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('every staff, client and service route answers 401 to an operator token', async () => {
    const token = await service.issuer.operatorToken();
    const routes = documented();
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      const [method, path] = route.split(' ');
      const res = await service.call(method.toUpperCase(), path.replace(/\{[^}]+\}/g, randomUUID()), token, method === 'get' ? undefined : {}, { 'x-virtue-tenant-id': randomUUID() });
      expect(`${route} ${res.status}`).toBe(`${route} 401`);
    }
  });
});
