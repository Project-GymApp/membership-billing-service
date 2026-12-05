import { Column, Entity, PrimaryColumn } from 'typeorm';
import { numericTransformer } from '../../database/numeric.transformer';

/** `enrollments`: at most one per client in a gym, held by `enrollments_one_per_client`. */
@Entity('enrollments')
export class Enrollment {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') clientId!: string;
  @Column('uuid') branchId!: string;
  @Column('numeric', { precision: 12, scale: 2, transformer: numericTransformer }) enrollmentFee!: number;
  @Column('char', { length: 3 }) currency!: string;
  @Column('timestamptz') enrolledAt!: Date;
  @Column('uuid') createdByStaffId!: string;
  @Column('text', { nullable: true }) notes!: string | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
