import { Column, Entity, PrimaryColumn } from 'typeorm';
import { numericTransformer } from '../../database/numeric.transformer';
import type { QuotedTerms } from '../interfaces/quoted-terms.interface';

/** `quotes`: the figures shown when going to charge, held 30 minutes for one sale. Updated only to mark it used. */
@Entity('quotes')
export class Quote {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('varchar', { length: 10 }) kind!: 'ENROLLMENT' | 'RENEWAL';
  @Column('uuid') clientId!: string;
  @Column('uuid') branchId!: string;
  @Column('uuid') planId!: string;
  @Column('varchar', { length: 40, nullable: true }) code!: string | null;
  @Column('jsonb') terms!: QuotedTerms;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) enrollmentFee!: number;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) total!: number;
  @Column('char', { length: 3 }) currency!: string;
  @Column('uuid') createdByStaffId!: string;
  @Column('timestamptz') createdAt!: Date;
  @Column('timestamptz') expiresAt!: Date;
  @Column('timestamptz', { nullable: true }) usedAt!: Date | null;
  @Column('uuid', { nullable: true }) usedById!: string | null;
}
