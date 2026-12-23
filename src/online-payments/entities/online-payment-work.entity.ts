import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('online_payment_work')
export class OnlinePaymentWork {
  @PrimaryColumn('uuid') onlinePaymentId!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz') nextAttemptAt!: Date;
  @Column('int', { default: 0 }) attempts!: number;
  @Column('timestamptz', { nullable: true }) doneAt!: Date | null;
}
