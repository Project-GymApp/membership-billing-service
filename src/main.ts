import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { createCore, serve, shutdown } from './app';
import { Logger } from './observability/logging';

async function bootstrap(): Promise<void> {
  const log = new Logger('bootstrap');
  if (existsSync('.env')) process.loadEnvFile('.env');
  const core = await createCore();
  const listeners = await serve(core);

  for (const [name, app] of Object.entries(listeners)) {
    log.info(`${name} listening`, { detail: await app.getUrl() });
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void (async () => {
        log.info('shutting down', { detail: signal });
        await shutdown(core, listeners);
        process.exit(0);
      })();
    });
  }
}

bootstrap().catch((err: Error) => {
  new Logger('bootstrap').error('refusing to start', { detail: err.message });
  process.exit(1);
});
