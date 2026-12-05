import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * One building block per file, and DTOs, entities and
 * exported types each in their own folder.
 */
const SRC = join(__dirname, '..', '..', 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

const sources = files(SRC).map((p) => ({ path: relative(SRC, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }));
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
const inFolder = (path: string, folder: string) => path.split('/').slice(0, -1).includes(folder);

const BLOCK = /^@(Module|Controller|Injectable|Entity)\(/gm;
const EXPORTED_CLASS = /^export (abstract )?class /gm;
const VALIDATED_PROPERTY = /^\s+@(Is[A-Z]\w*|Matches|Min|Max|MinLength|MaxLength|Length|Array[A-Z]\w*|ValidateNested|Validate)\(/m;
const EXPORTED_TYPE = /^export (interface|type) /m;

/** Files not yet split; empties by T053, then this list goes. */
const PENDING: string[] = [
  'app.ts',
  'charges/charges.ts',
  'clients/dependencies.ts',
  'clients/http.ts',
  'common/error.filter.ts',
  'core.module.ts',
  'database/db.ts',
  'health/health.controller.ts',
  'memberships/expiry.sweeper.ts',
  'memberships/memberships.ts',
  'memberships/records.ts',
  'messaging/outbox.ts',
  'observability/correlation.ts',
  'observability/logging.ts',
  'payment-methods/payment-methods.ts',
  'pricing/duration.ts',
  'pricing/pricing.ts',
  'reporting/reporting.ts',
  'sales/dto/sales.dto.ts',
  'sales/idempotency.ts',
  'sales/sales.service.ts',
  'security/service-token.guard.ts',
  'security/session.guard.ts',
];

function violations(): string[] {
  return sources
    .filter(({ path, text }) => {
      if (count(text, BLOCK) > 1 || count(text, EXPORTED_CLASS) > 1) return true;
      if (/^@Entity\(/m.test(text) && !inFolder(path, 'entities')) return true;
      if (VALIDATED_PROPERTY.test(text) && !inFolder(path, 'dto') && !path.startsWith('config/')) return true;
      if (EXPORTED_TYPE.test(text) && !inFolder(path, 'interfaces')) return true;
      return false;
    })
    .map(({ path }) => path)
    .sort();
}

describe('architecture: source structure', () => {
  it('found the source tree', () => {
    expect(sources.length).toBeGreaterThan(10);
  });

  it('declares one building block per file, with DTOs, entities and exported types in their folders', () => {
    expect(violations()).toEqual(PENDING);
  });
});
