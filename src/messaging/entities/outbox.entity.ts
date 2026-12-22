import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('outbox')
export class Outbox {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid', { nullable: true }) tenantId!: string | null;
  @Column('varchar', { length: 100 }) eventType!: string;
  @Column('jsonb') payload!: object;
  @Column('timestamptz') occurredAt!: Date;
  @Column('timestamptz', { nullable: true }) publishedAt!: Date | null;
  @Column('int', { default: 0 }) attempts!: number;
}
