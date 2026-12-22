import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('receipt_counters')
export class ReceiptCounter {
  @PrimaryColumn('uuid') tenantId!: string;
  @Column('int') lastNumber!: number;
}
