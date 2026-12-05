import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `receipt_counters`: each gym's last receipt number. */
@Entity('receipt_counters')
export class ReceiptCounter {
  @PrimaryColumn('uuid') tenantId!: string;
  @Column('int') lastNumber!: number;
}
