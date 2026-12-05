import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Rules held as code: no DELETE anywhere, and no call to another service
 * while a transaction is open. How the database is reached is db-access.spec.ts.
 */
const SRC = join(__dirname, '..', '..', 'src');
const MIGRATIONS = join(__dirname, '..', '..', 'src', 'database', 'migrations', 'sql');

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(f) ? [p] : [];
  });
}

const sources = files(SRC, /\.ts$/).map((p) => ({ path: relative(SRC, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }));

/** The text of every argument list of `name(...)` in `text`, parentheses balanced, strings skipped. */
function callBodies(text: string, name: RegExp): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(name)) {
    let depth = 0;
    let quote: string | null = null;
    const start = m.index! + m[0].length - 1; // at the "("
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) {
        out.push(text.slice(start, i + 1));
        break;
      }
    }
  }
  return out;
}

describe('architecture', () => {
  it('has no DELETE, TRUNCATE or DROP in source or migrations', () => {
    const all = [...sources, ...files(MIGRATIONS, /\.sql$/).map((p) => ({ path: p, text: readFileSync(p, 'utf8') }))];
    const offenders = all.filter(({ text }) => /\b(DELETE\s+FROM|TRUNCATE\s|DROP\s+TABLE|GRANT[^;]*\bDELETE\b)/i.test(text));
    expect(offenders.map((o) => o.path)).toEqual([]);
  });

  it('serves no DELETE route', () => {
    expect(sources.filter(({ text }) => /@(Delete|All)\(/.test(text)).map((s) => s.path)).toEqual([]);
  });

  it('reaches other services only through src/clients, over HttpService', () => {
    expect(sources.filter(({ text }) => /\bfetch\(/.test(text)).map((s) => s.path)).toEqual([]);
    expect(sources.filter(({ path, text }) => !path.startsWith('clients/') && /@nestjs\/axios|from 'axios'/.test(text)).map((s) => s.path)).toEqual([]);
  });

  it('calls no other service inside a transaction', () => {
    const outbound = /\b(this\.(people|organization|catalog|facts|caller|http)\b|tokens\.token\(|fetch\()/;
    const offenders = sources.flatMap(({ path, text }) =>
      callBodies(text, /\btransaction\.(run|system)\(/g).filter((body) => outbound.test(body)).map(() => path),
    );
    expect(offenders).toEqual([]);
  });

  it('the transaction scan itself finds a call where there is one', () => {
    const sample = `this.transaction.run(t, async (em) => { await this.catalog.terms(t); })`;
    expect(callBodies(sample, /\btransaction\.run\(/g).some((b) => /this\.catalog\b/.test(b))).toBe(true);
  });
});
