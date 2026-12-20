import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod, type Type } from '@nestjs/common';

import { API_MODULES } from '../../src/app';

/**
 * openapi/billing.yaml is the published contract: every route served on 8087 is
 * documented there and nothing documented is missing from the service.
 */
const doc = readFileSync(join(__dirname, '..', '..', 'openapi', 'billing.yaml'), 'utf8');

function documented(): string[] {
  const paths = doc.slice(doc.indexOf('\npaths:'), doc.indexOf('\ncomponents:'));
  const routes: string[] = [];
  let current = '';
  for (const line of paths.split('\n')) {
    const path = /^ {2}(\/\S+):$/.exec(line);
    if (path) current = path[1];
    const method = /^ {4}(get|post|put|patch|delete):$/.exec(line);
    if (method) routes.push(`${method[1]} ${current}`);
  }
  return routes;
}

function served(): string[] {
  const controllers = API_MODULES.flatMap((m) => (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, m) as Type[]) ?? []);
  return controllers.flatMap((c) => {
    const base = Reflect.getMetadata(PATH_METADATA, c) as string;
    return Object.getOwnPropertyNames(c.prototype)
      .map((name) => c.prototype[name])
      .filter((fn) => typeof fn === 'function' && Reflect.hasMetadata(METHOD_METADATA, fn))
      .map((fn) => {
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number].toLowerCase();
        const sub = (Reflect.getMetadata(PATH_METADATA, fn) as string) ?? '/';
        return `${method} /${[base, sub].join('/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '').replace(/:([A-Za-z]+)/g, '{$1}')}`;
      });
  });
}

describe('OpenAPI conformance', () => {
  it('documents exactly the routes served on 8087', () => {

    expect(served().sort()).toEqual(documented().sort());
    expect(documented().length).toBe(37); // 32 + the four client portal routes (013) + C33 (014)
  });
});
