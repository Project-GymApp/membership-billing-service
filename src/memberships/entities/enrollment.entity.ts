import { Column, Entity, PrimaryColumn } from 'typeorm';
import { numericTransformer } from '../../database/numeric.transformer';

@Entity('enrollments')
export class Enrollment {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') clientId!: string;
  @Column('uuid') branchId!: string;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) enrollmentFee!: number;
  @Column('char', { length: 3 }) currency!: string;
  @Column('timestamptz') enrolledAt!: Date;
  @Column('uuid', { nullable: true }) createdByStaffId!: string | null;
  @Column('uuid', { nullable: true }) orderId!: string | null;
  @Column('text', { nullable: true }) notes!: string | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
