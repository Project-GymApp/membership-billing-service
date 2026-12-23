import { Column, Entity, PrimaryColumn } from 'typeorm';
import { numericTransformer } from '../../database/numeric.transformer';
import type { UnsoldReason } from '../interfaces/unsold-reason.interface';

@Entity('online_payments')
export class OnlinePayment {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') orderId!: string;
  @Column('varchar', { length: 60 }) reference!: string;
  @Column('varchar', { length: 8 }) state!: 'STARTED' | 'APPROVED' | 'ENDED';
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) amount!: number;
  @Column('char', { length: 3 }) currency!: string;
  @Column('varchar', { length: 40, nullable: true }) means!: string | null;
  @Column('timestamptz', { nullable: true }) startedAt!: Date | null;
  @Column('timestamptz', { nullable: true }) approvedAt!: Date | null;
  @Column('timestamptz', { nullable: true }) endedAt!: Date | null;
  @Column('varchar', { length: 6, nullable: true }) outcome!: 'SOLD' | 'UNSOLD' | null;
  @Column('varchar', { length: 16, nullable: true }) unsoldReason!: UnsoldReason | null;
  @Column('timestamptz', { nullable: true }) resolvedAt!: Date | null;
  @Column('uuid', { nullable: true }) resolvedByStaffId!: string | null;
  @Column('varchar', { length: 300, nullable: true }) resolution!: string | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
