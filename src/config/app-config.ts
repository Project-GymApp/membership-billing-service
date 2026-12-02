import { applyDecorators } from '@nestjs/common';
import { Type, plainToInstance } from 'class-transformer';
import { IsInt, IsString, Max, Min, MinLength, ValidateBy, validateSync } from 'class-validator';

/**
 * Every variable validated at start; the service refuses to run on a missing or
 * malformed one. An error names the variable, never its value.
 */
const IsUrl = () =>
  ValidateBy({ name: 'isUrl', validator: { validate: (v) => typeof v === 'string' && URL.canParse(v) } });

const PositiveInt = () => applyDecorators(Type(() => Number), IsInt(), Min(1));
const Port = () => applyDecorators(PositiveInt(), Max(65535));

export class AppConfig {
  // --- Database: billing_app may SELECT, INSERT, UPDATE - never DELETE.
  @IsUrl() DATABASE_URL!: string;
  @IsUrl() MIGRATION_DATABASE_URL!: string;

  @IsString() @MinLength(1) BROKER_URL!: string;
  @PositiveInt() RELAY_INTERVAL_MS = 1000;
  @PositiveInt() EXPIRY_INTERVAL_MS = 60_000;

  // --- Staff sessions and service tokens, verified against Auth's key set.
  @IsUrl() AUTH_JWKS_URL!: string;

  // --- This service's own service tokens (001 C21, research R-405).
  @IsUrl() AUTH_TOKEN_URL!: string;
  @IsString() @MinLength(1) BILLING_SERVICE_KEY_FILE!: string;
  @IsString() @MinLength(1) BILLING_SERVICE_KEY_ID!: string;

  // --- What a sale is checked against (contracts/calls.md).
  @IsUrl() PEOPLE_BASE_URL!: string;
  @IsUrl() ORGANIZATION_BASE_URL!: string;
  @IsUrl() CATALOG_BASE_URL!: string;
  @PositiveInt() DEPENDENCY_TIMEOUT_MS = 2000;
  @Type(() => Number) @IsInt() @Min(0) @Max(5) DEPENDENCY_RETRIES = 2;

  @Port() APP_PORT = 8087;
  @Port() MANAGEMENT_PORT = 8187;
}

const KEYS = new Set(Object.keys(new AppConfig()));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const declared = Object.fromEntries(Object.entries(env).filter(([k]) => KEYS.has(k)));
  const config = plainToInstance(AppConfig, declared, { exposeDefaultValues: true });
  const issues = validateSync(config).map((e) => `${e.property}: ${Object.keys(e.constraints ?? {}).join(', ')}`);
  if (config.APP_PORT === config.MANAGEMENT_PORT) issues.push('MANAGEMENT_PORT: ports must differ');
  if (issues.length) throw new Error(`Invalid configuration - ${issues.join('; ')}`);
  return config;
}
