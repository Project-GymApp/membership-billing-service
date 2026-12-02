import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer } from '@testcontainers/rabbitmq';
import { migrate } from '../src/database/migrate';
import { TEST_APP_PASSWORD, appUrlFrom } from './support/db';

/**
 * Starts PostgreSQL and RabbitMQ once for the whole run, then migrates.
 *
 * TEST_DB_URL (owner role) and TEST_AMQP_URL skip the containers: Testcontainers
 * cannot negotiate with Docker Desktop on Windows (002's isolation-pattern note).
 * What is under test is PostgreSQL's and RabbitMQ's behaviour, not Testcontainers'.
 */
export default async function globalSetup(): Promise<void> {
  const holder = globalThis as { __containers?: Array<{ stop(): Promise<unknown> }> };
  holder.__containers = [];

  if (!process.env.TEST_DB_URL) {
    const pg = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('billing')
      .withUsername('billing_owner')
      .withPassword('owner_password')
      .start();
    holder.__containers.push(pg);
    process.env.TEST_DB_URL = pg.getConnectionUri();
  }

  if (!process.env.TEST_AMQP_URL) {
    const mq = await new RabbitMQContainer('rabbitmq:4-alpine').start();
    holder.__containers.push(mq);
    process.env.TEST_AMQP_URL = mq.getAmqpUrl();
  }

  await migrate(process.env.TEST_DB_URL, TEST_APP_PASSWORD);
  process.env.TEST_APP_DB_URL = appUrlFrom(process.env.TEST_DB_URL);
}
