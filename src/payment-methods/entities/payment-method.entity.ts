import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('payment_methods')
export class PaymentMethod {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('varchar', { length: 60 }) name!: string;
  @Column('varchar', { length: 60 }) nameKey!: string;
  @Column('text', { nullable: true }) description!: string | null;
  @Column('int', { default: 0 }) displayOrder!: number;
  @Column('varchar', { length: 8, default: 'ACTIVE' }) status!: 'ACTIVE' | 'INACTIVE';
  @Column('varchar', { length: 6, default: 'STAFF' }) kind!: 'STAFF' | 'ONLINE';
  @Column('int', { default: 1 }) version!: number;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
