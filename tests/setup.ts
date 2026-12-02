// Jest setup. PostgreSQL and RabbitMQ are started once, in global-setup.ts,
// and reached through TEST_DB_URL / TEST_AMQP_URL.
jest.setTimeout(120_000);
