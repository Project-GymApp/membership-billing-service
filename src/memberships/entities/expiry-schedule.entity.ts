import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `expiry_schedule`: untenanted, so the sweeper finds due rows across gyms. */
@Entity('expiry_schedule')
export class ExpirySchedule {
  @PrimaryColumn('uuid') membershipId!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz') dueAt!: Date;
  @Column('timestamptz', { nullable: true }) doneAt!: Date | null;
}
