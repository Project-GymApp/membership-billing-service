import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('idempotency_keys')
export class IdempotencyKey {
  @PrimaryColumn('uuid') tenantId!: string;
  @PrimaryColumn('varchar', { length: 100 }) key!: string;
  @Column('char', { length: 64 }) requestHash!: string;
  @Column('int', { nullable: true }) responseStatus!: number | null;
  @Column('jsonb', { nullable: true }) responseBody!: object | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
