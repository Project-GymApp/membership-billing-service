import { Column, Entity, PrimaryColumn } from 'typeorm';
import { numericTransformer } from '../../database/numeric.transformer';

/**
 * `memberships`: the sale's terms copied in and never refreshed. At most one
 * ACTIVE per client, held by `memberships_one_active`.
 */
@Entity('memberships')
export class Membership {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') clientId!: string;
  @Column('varchar', { length: 10 }) origin!: 'ENROLLMENT' | 'RENEWAL';
  @Column('uuid', { nullable: true }) enrollmentId!: string | null;
  @Column('uuid', { nullable: true }) previousMembershipId!: string | null;
  @Column('uuid') soldAtBranchId!: string;
  @Column('uuid') createdByStaffId!: string;
  @Column('uuid') planId!: string;
  @Column('varchar', { length: 100 }) planName!: string;
  @Column('text', { nullable: true }) planDescription!: string | null;
  @Column('int') durationValue!: number;
  @Column('varchar', { length: 5 }) durationUnit!: string;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) basePrice!: number;
  @Column('uuid', { nullable: true }) promotionId!: string | null;
  @Column('varchar', { length: 100, nullable: true }) promotionName!: string | null;
  @Column('varchar', { length: 30, nullable: true }) promotionCode!: string | null;
  @Column('varchar', { length: 10, nullable: true }) discountType!: string | null;
  @Column('numeric', { precision: 12, scale: 2, nullable: true, transformer: numericTransformer }) discountValue!: number | null;
  @Column('numeric', { precision: 12, scale: 2, default: 0, transformer: numericTransformer }) discountAmount!: number;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) finalPrice!: number;
  @Column('char', { length: 3 }) currency!: string;
  @Column('timestamptz') startsAt!: Date;
  @Column('timestamptz') endsAt!: Date;
  @Column('varchar', { length: 8, default: 'ACTIVE' }) status!: 'ACTIVE' | 'EXPIRED' | 'ENDED';
  @Column('timestamptz', { nullable: true }) endedAt!: Date | null;
  @Column('uuid', { nullable: true }) endedByStaffId!: string | null;
  @Column('text', { nullable: true }) endReason!: string | null;
  @Column('timestamptz', { nullable: true }) branchesChangedAt!: Date | null;
  @Column('uuid', { nullable: true }) branchesChangedByStaffId!: string | null;
  @Column('int', { default: 1 }) version!: number;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
