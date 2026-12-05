import { Column, Entity, PrimaryColumn } from 'typeorm';
import { numericTransformer } from '../../database/numeric.transformer';

/** `charges`: only a renewal is ever unpaid, and at most one per client, held by `charges_one_pending`. */
@Entity('charges')
export class Charge {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') clientId!: string;
  @Column('varchar', { length: 14 }) origin!: 'ENROLLMENT_FEE' | 'MEMBERSHIP' | 'RENEWAL';
  @Column('uuid', { nullable: true }) enrollmentId!: string | null;
  @Column('uuid', { nullable: true }) membershipId!: string | null;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) amount!: number;
  @Column('char', { length: 3 }) currency!: string;
  @Column('jsonb', { nullable: true }) terms!: object | null;
  @Column('timestamptz', { nullable: true }) dueAt!: Date | null;
  @Column('varchar', { length: 7 }) status!: 'PENDING' | 'PAID' | 'VOIDED';
  @Column('uuid', { nullable: true }) paymentId!: string | null;
  @Column('timestamptz', { nullable: true }) voidedAt!: Date | null;
  @Column('uuid', { nullable: true }) voidedByStaffId!: string | null;
  @Column('text', { nullable: true }) voidReason!: string | null;
  @Column('uuid') createdByStaffId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
