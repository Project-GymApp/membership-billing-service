import { type DynamicModule, type INestApplication, type INestApplicationContext, Module, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ChargesModule } from './charges/charges';
import { MembershipsModule } from './memberships/memberships';
import { PaymentMethodsModule } from './payment-methods/payment-methods';
import { ReportingModule } from './reporting/reporting';
import { SalesModule } from './sales/sales.module';
import { ErrorFilter } from './common/error.filter';
import { validationPipe } from './common/validation';
import type { AppConfig } from './config/app-config';
import { CoreModule, SharedModule } from './core.module';
import { HealthModule } from './health/health.module';
import { correlationMiddleware } from './observability/correlation';

/**
 * Two listeners (research R-401), each its own Nest application over the one
 * core:
 *
 * - 8087  `/api/v1` (staff); `/internal/v1` C14-C16 (Reporting)
 * - 8187  health and metrics
 *
 * No operator port: nothing here is written by an operator.
 */
export const API_MODULES: Type[] = [PaymentMethodsModule, SalesModule, MembershipsModule, ChargesModule, ReportingModule];
export const MANAGEMENT_MODULES: Type[] = [HealthModule];

/** Builds the core and runs its bootstrap hooks. Rejects before any port opens on bad configuration. */
export function createCore(env: NodeJS.ProcessEnv = process.env): Promise<INestApplicationContext> {
  // abortOnError: false, or Nest calls process.abort() instead of rejecting.
  return NestFactory.createApplicationContext(CoreModule.forRoot(env), { logger: false, abortOnError: false });
}

export interface Listeners {
  readonly application: INestApplication;
  readonly management: INestApplication;
}

@Module({})
class ListenerModule {}

/** Opens the two listeners over `core`. Port 0 picks a free port, for tests. */
export async function serve(core: INestApplicationContext, ports?: { application: number; management: number }): Promise<Listeners> {
  const config = core.get<ConfigService<AppConfig, true>>(ConfigService);
  const p = ports ?? {
    application: config.get('APP_PORT', { infer: true }),
    management: config.get('MANAGEMENT_PORT', { infer: true }),
  };
  const open = async (modules: Type[], port: number, problemDetails: boolean): Promise<INestApplication> => {
    const root: DynamicModule = { module: ListenerModule, imports: [SharedModule.from(core), ...modules] };
    const app = await NestFactory.create(root, { logger: false, abortOnError: false });
    app.use(correlationMiddleware);
    app.useGlobalPipes(validationPipe());
    if (problemDetails) app.useGlobalFilters(new ErrorFilter());
    await app.listen(port);
    return app;
  };
  return {
    application: await open(API_MODULES, p.application, true),
    management: await open(MANAGEMENT_MODULES, p.management, false),
  };
}

/** Listeners first, then the core: sweeper, relay, broker, pool. */
export async function shutdown(core: INestApplicationContext, listeners: Listeners): Promise<void> {
  for (const app of Object.values(listeners)) await app.close();
  await core.close();
}
