export default async function globalTeardown(): Promise<void> {
  const holder = globalThis as { __containers?: Array<{ stop(): Promise<unknown> }> };
  for (const c of holder.__containers ?? []) await c.stop();
}
