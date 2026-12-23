import { Column, Entity, PrimaryColumn } from 'typeorm';
import { numericTransformer } from '../../database/numeric.transformer';

@Entity('payments')
export class Payment {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') clientId!: string;
  @Column('uuid') paymentMethodId!: string;
  @Column('uuid', { nullable: true }) receivedByStaffId!: string | null;
  @Column('uuid', { nullable: true }) onlinePaymentId!: string | null;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) amount!: number;
  @Column('char', { length: 3 }) currency!: string;
  @Column('timestamptz') paidAt!: Date;
  @Column('int') receiptNumber!: number;
  @Column('varchar', { length: 60, nullable: true }) reference!: string | null;
  @Column('text', { nullable: true }) notes!: string | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
