import { randomUUID } from 'node:crypto';
import type { Tx } from '../database/db';
import type { PurchasableTerms } from '../clients/dependencies';
import { announce } from '../messaging/outbox';
import { sqlMoney } from '../pricing/pricing';

/**
 * Writing and reading memberships inside a caller's transaction. Shared by
 * enrollment, renewal, settlement, the expiry sweeper and the staff reads.
 */

/** What a sale fixed, copied into the membership and never refreshed (FR-005). */
export interface SoldTerms {
  readonly terms: PurchasableTerms;
  readonly branchId: string;
  readonly discountCents: number;
  readonly finalCents: number;
  readonly currency: string;
}

export interface NewMembership {
  readonly tenantId: string;
  readonly clientId: string;
  readonly origin: 'ENROLLMENT' | 'RENEWAL';
  readonly enrollmentId: string | null;
  readonly previousMembershipId: string | null;
  readonly staffId: string;
  readonly sold: SoldTerms;
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export async function insertMembership(tx: Tx, m: NewMembership): Promise<string> {
  const id = randomUUID();
  const t = m.sold.terms;
  const p = t.promotion;
  await tx.query(
    `INSERT INTO memberships (id, tenant_id, client_id, origin, enrollment_id, previous_membership_id, sold_at_branch_id,
        created_by_staff_id, plan_id, plan_name, plan_description, duration_value, duration_unit, base_price,
        promotion_id, promotion_name, promotion_code, discount_type, discount_value, discount_amount, final_price,
        currency, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
    [id, m.tenantId, m.clientId, m.origin, m.enrollmentId, m.previousMembershipId, m.sold.branchId, m.staffId,
      t.planId, t.name, t.description ?? null, t.durationValue, t.durationUnit, t.basePrice,
      p?.promotionId ?? null, p?.name ?? null, p?.code ?? null, p?.discountType ?? null, p?.discountValue ?? null,
      sqlMoney(m.sold.discountCents), sqlMoney(m.sold.finalCents), m.sold.currency, m.startsAt, m.endsAt],
  );
  // Authorized branches start as those the plan was offered at (FR-008).
  for (const branchId of new Set(t.offeredBranchIds)) {
    await tx.query('INSERT INTO membership_branches (tenant_id, membership_id, branch_id) VALUES ($1, $2, $3)', [m.tenantId, id, branchId]);
  }
  await tx.query('INSERT INTO expiry_schedule (membership_id, tenant_id, due_at) VALUES ($1, $2, $3)', [id, m.tenantId, m.endsAt]);
  return id;
}

export interface MembershipRow {
  id: string;
  client_id: string;
  origin: 'ENROLLMENT' | 'RENEWAL';
  enrollment_id: string | null;
  previous_membership_id: string | null;
  sold_at_branch_id: string;
  created_by_staff_id: string;
  plan_id: string;
  plan_name: string;
  plan_description: string | null;
  duration_value: number;
  duration_unit: string;
  base_price: string;
  promotion_id: string | null;
  promotion_name: string | null;
  promotion_code: string | null;
  discount_type: string | null;
  discount_value: string | null;
  discount_amount: string;
  final_price: string;
  currency: string;
  starts_at: Date;
  ends_at: Date;
  status: 'ACTIVE' | 'EXPIRED' | 'ENDED';
  ended_at: Date | null;
  ended_by_staff_id: string | null;
  end_reason: string | null;
  version: number;
  created_at: Date;
}

/**
 * Expires `m` if it is still ACTIVE and its end has passed (FR-011, research
 * R-407, R-409): status, schedule row and a SYSTEM announcement in the
 * caller's transaction. True when it expired it; a second caller finds it no
 * longer ACTIVE and does nothing.
 */
export async function expireIfDue(tx: Tx, tenantId: string, membershipId: string, now = new Date()): Promise<boolean> {
  const { rows } = await tx.query<{ client_id: string; ends_at: Date }>(
    `UPDATE memberships SET status = 'EXPIRED', version = version + 1, updated_at = now()
      WHERE id = $1 AND status = 'ACTIVE' AND ends_at <= $2 RETURNING client_id, ends_at`,
    [membershipId, now],
  );
  if (!rows[0]) return false;
  await tx.query('UPDATE expiry_schedule SET done_at = now() WHERE membership_id = $1 AND done_at IS NULL', [membershipId]);
  await announce(tx, {
    tenantId,
    eventType: 'billing.membership.expired',
    actorStaffId: null,
    occurredAt: rows[0].ends_at,
    payload: { membershipId, clientId: rows[0].client_id },
  });
  return true;
}

/**
 * The client's active membership, locked; one already past its end is expired
 * here first (research R-407), so it does not block a sale for up to a sweep.
 */
export async function lockActive(tx: Tx, tenantId: string, clientId: string): Promise<MembershipRow | undefined> {
  const { rows } = await tx.query<MembershipRow>(
    `SELECT * FROM memberships WHERE client_id = $1 AND status = 'ACTIVE' FOR UPDATE`,
    [clientId],
  );
  const active = rows[0];
  if (active && (await expireIfDue(tx, tenantId, active.id))) return undefined;
  return active;
}

/** The client's most recent membership, the one a renewal follows. */
export async function latestMembershipId(tx: Tx, clientId: string): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    'SELECT id FROM memberships WHERE client_id = $1 ORDER BY starts_at DESC, created_at DESC LIMIT 1',
    [clientId],
  );
  return rows[0]?.id ?? null;
}

export async function authorizedBranches(tx: Tx, membershipIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(membershipIds.map((id) => [id, []]));
  if (!membershipIds.length) return out;
  const { rows } = await tx.query<{ membership_id: string; branch_id: string }>(
    'SELECT membership_id, branch_id FROM membership_branches WHERE membership_id = ANY($1::uuid[]) AND active ORDER BY branch_id',
    [membershipIds],
  );
  for (const r of rows) out.get(r.membership_id)!.push(r.branch_id);
  return out;
}

export function membershipView(r: MembershipRow, branchIds: string[]) {
  return {
    membershipId: r.id,
    clientId: r.client_id,
    origin: r.origin,
    previousMembershipId: r.previous_membership_id,
    soldAtBranchId: r.sold_at_branch_id,
    soldByStaffId: r.created_by_staff_id,
    plan: {
      planId: r.plan_id,
      name: r.plan_name,
      description: r.plan_description,
      durationValue: r.duration_value,
      durationUnit: r.duration_unit,
      basePrice: Number(r.base_price),
    },
    promotion: r.promotion_id
      ? { promotionId: r.promotion_id, name: r.promotion_name, code: r.promotion_code, discountType: r.discount_type, discountValue: Number(r.discount_value) }
      : null,
    discountAmount: Number(r.discount_amount),
    finalPrice: Number(r.final_price),
    currency: r.currency,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
    status: r.status,
    endedAt: r.ended_at?.toISOString() ?? null,
    endReason: r.end_reason,
    authorizedBranchIds: branchIds,
    version: r.version,
  };
}

export type MembershipView = ReturnType<typeof membershipView>;
