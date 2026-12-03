import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Every event this service publishes is one Audit (006) records, reading only
 * payload fields this service sends. Read from Audit's own repository - a
 * missing repository fails, never skips.
 */
const AUDIT = process.env.AUDIT_REPO ?? resolve(__dirname, '..', '..', '..', 'audit-service');
const PUBLISHED: Record<string, string[]> = {
  'billing.enrollment.completed': ['enrollmentId', 'clientId', 'branchId', 'membershipId'],
  'billing.membership.created': ['membershipId', 'clientId', 'planId', 'startsAt', 'endsAt', 'finalPrice'],
  'billing.membership.renewed': ['membershipId', 'previousMembershipId', 'clientId', 'planId', 'startsAt', 'endsAt', 'finalPrice'],
  'billing.membership.expired': ['membershipId', 'clientId'],
  'billing.membership.ended': ['membershipId', 'clientId', 'reason'],
  'billing.charge.created': ['chargeId', 'clientId', 'amount', 'origin', 'dueAt'],
  'billing.charge.settled': ['chargeId', 'paymentId', 'clientId'],
  'billing.charge.voided': ['chargeId', 'clientId', 'reason'],
  'billing.payment.registered': ['paymentId', 'clientId', 'amount', 'paymentMethodName', 'receiptNumber'],
};

describe('Audit records every Membership & Billing event', () => {
  const file = join(AUDIT, 'src', 'recording', 'catalogue.ts');

  it('finds Audit\'s catalogue', () => {
    expect(existsSync(file)).toBe(true);
  });

  it.each(Object.entries(PUBLISHED))('%s is catalogued, reading only fields this service sends', (type, sent) => {
    const source = readFileSync(file, 'utf8');
    const line = source.split('\n').find((l) => l.includes(`'${type}'`));
    expect(line).toBeDefined();
    const read = [...line!.matchAll(/'([a-zA-Z]+Id)'|\{([a-zA-Z]+)\}/g)].map((m) => m[1] ?? m[2]);
    for (const field of read) expect(sent).toContain(field);
    // `client` adds the related CLIENT from clientId (006 consumed-events.md).
    if (line!.includes(', client)')) expect(sent).toContain('clientId');
  });
});
