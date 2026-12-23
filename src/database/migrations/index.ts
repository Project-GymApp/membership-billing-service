import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MigrationInterface, QueryRunner } from 'typeorm';

type MigrationClass = new () => MigrationInterface;

function sqlMigration(name: string, file: string, prepare?: (qr: QueryRunner) => Promise<unknown>): MigrationClass {
  return class implements MigrationInterface {
    readonly name = name;

    async up(qr: QueryRunner): Promise<void> {
      if (prepare) await prepare(qr);
      await qr.query(readFileSync(join(__dirname, 'sql', file), 'utf8'));
    }

    async down(): Promise<void> {
      throw new Error('migrations are forward only');
    }
  };
}

export function migrations(appPassword: string): MigrationClass[] {
  return [
    sqlMigration('RolesAndGrants0000000000001', '001_roles_and_grants.sql', (qr) =>
      qr.query("SELECT set_config('virtue.app_password', $1, true)", [appPassword]),
    ),
    sqlMigration('PaymentMethods0000000000002', '002_payment_methods.sql'),
    sqlMigration('Memberships0000000000003', '003_memberships.sql'),
    sqlMigration('ChargesPayments0000000000004', '004_charges_payments.sql'),
    sqlMigration('Idempotency0000000000005', '005_idempotency.sql'),
    sqlMigration('OutboxExpiry0000000000006', '006_outbox_expiry.sql'),
    sqlMigration('Quotes0000000000007', '007_quotes.sql'),
    sqlMigration('MembershipIncludedActivities0000000000008', '008_membership_included_activities.sql'),
    sqlMigration('OnlineEnrollment0000000000009', '009_online_enrollment.sql'),
  ];
}
