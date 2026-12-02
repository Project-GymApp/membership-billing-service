import { loadConfig } from '../../src/config/app-config';

const VALID = {
  DATABASE_URL: 'postgres://billing_app:secret-pw@localhost:5438/billing',
  MIGRATION_DATABASE_URL: 'postgres://billing_owner:owner-pw@localhost:5438/billing',
  BROKER_URL: 'amqp://virtue:broker-pw@localhost:5672',
  AUTH_JWKS_URL: 'http://localhost:8083/internal/v1/.well-known/jwks.json',
  AUTH_TOKEN_URL: 'http://localhost:8083/internal/v1/oauth/token',
  BILLING_SERVICE_KEY_FILE: 'keys/billing.pem',
  BILLING_SERVICE_KEY_ID: 'k1',
  PEOPLE_BASE_URL: 'http://localhost:8082',
  ORGANIZATION_BASE_URL: 'http://localhost:8081',
  CATALOG_BASE_URL: 'http://localhost:8086',
};

describe('configuration', () => {
  it('accepts a complete environment and applies the defaults', () => {
    const c = loadConfig(VALID);
    expect([c.APP_PORT, c.MANAGEMENT_PORT, c.DEPENDENCY_TIMEOUT_MS, c.DEPENDENCY_RETRIES, c.EXPIRY_INTERVAL_MS]).toEqual([
      8087, 8187, 2000, 2, 60000,
    ]);
  });

  it('names a missing or malformed variable and never echoes a value', () => {
    const { CATALOG_BASE_URL: _c, ...rest } = VALID;
    let message = '';
    try {
      loadConfig({ ...rest, MIGRATION_DATABASE_URL: 'not a url owner-pw' });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('CATALOG_BASE_URL');
    expect(message).toContain('MIGRATION_DATABASE_URL');
    expect(message).not.toContain('owner-pw');
  });
});
