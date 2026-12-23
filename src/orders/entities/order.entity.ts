import { Column, Entity, PrimaryColumn } from 'typeorm';
import { numericTransformer } from '../../database/numeric.transformer';
import type { QuotedTerms } from '../../sales/interfaces/quoted-terms.interface';

@Entity('orders')
export class Order {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') clientId!: string;
  @Column('varchar', { length: 10 }) kind!: 'ENROLLMENT' | 'RENEWAL';
  @Column('uuid') branchId!: string;
  @Column('uuid') planId!: string;
  @Column('jsonb') terms!: QuotedTerms;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) enrollmentFee!: number;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) total!: number;
  @Column('char', { length: 3 }) currency!: string;
  @Column('varchar', { length: 64 }) timezone!: string;
  @Column('varchar', { length: 6, default: 'OPEN' }) state!: 'OPEN' | 'SOLD' | 'CLOSED';
  @Column('varchar', { length: 14, nullable: true }) closeReason!: 'DROPPED' | 'REPLACED' | 'SOLD_AT_DESK' | 'NOT_SOLD_NOW' | null;
  @Column('uuid', { nullable: true }) paymentId!: string | null;
  @Column('uuid', { nullable: true }) membershipId!: string | null;
  @Column('timestamptz') createdAt!: Date;
  @Column('timestamptz') holdsUntil!: Date;
  @Column('timestamptz', { nullable: true }) settledAt!: Date | null;
}
