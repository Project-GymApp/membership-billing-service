import { type DynamicModule, type INestApplication, type INestApplicationContext, Module, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ChargesModule } from './charges/charges.module';
import { MembershipsModule } from './memberships/memberships.module';
import { MeModule } from './me/me.module';
import { PaymentMethodsModule } from './payment-methods/payment-methods.module';
import { BillingReportsModule } from './billing-reports/billing-reports.module';
import { EligibilityModule } from './eligibility/eligibility.module';
import { SalesModule } from './sales/sales.module';
import { ApiErrorFilter } from './common/filters/api-error.filter';
import { validationPipe } from './common/pipes/validation.pipe';
import type { AppConfig } from './config/app-config';
import type { Listeners } from './common/interfaces/listeners.interface';
import { CoreModule } from './core.module';
import { SharedModule } from './shared.module';
import { HealthModule } from './health/health.module';
import { correlationMiddleware } from './observability/correlation';

/**
 * Two listeners, each its own Nest application over the one
 * core:
 *
 * - 8087  `/api/v1` (staff); `/internal/v1` (Reporting; C33 for Scheduling)
 * - 8187  health and metrics
 *
 * No operator port: nothing here is written by an operator.
 */
export const API_MODULES: Type[] = [PaymentMethodsModule, SalesModule, MembershipsModule, ChargesModule, MeModule, BillingReportsModule, EligibilityModule];
export const MANAGEMENT_MODULES: Type[] = [HealthModule];

/** Builds the core and runs its bootstrap hooks. Rejects before any port opens on bad configuration. */
export function createCore(env: NodeJS.ProcessEnv = process.env): Promise<INestApplicationContext> {
  // abortOnError: false, or Nest calls process.abort() instead of rejecting.
  return NestFactory.createApplicationContext(CoreModule.forRoot(env), { logger: false, abortOnError: false });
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
    if (problemDetails) app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(port);
    return app;
  };
  return {
    application: await open(API_MODULES, p.application, true),
    management: await open(MANAGEMENT_MODULES, p.management, false),
  };
}

/** Listeners first, then the core: sweeper, relay, broker, data source. */
export async function shutdown(core: INestApplicationContext, listeners: Listeners): Promise<void> {
  for (const app of Object.values(listeners)) await app.close();
  await core.close();
}
