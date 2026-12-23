import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('online_payment_gyms')
export class OnlinePaymentGym {
  @PrimaryColumn('uuid') tenantId!: string;
  @Column('boolean') connected!: boolean;
  @Column('varchar', { length: 500 }) payUrl!: string;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
