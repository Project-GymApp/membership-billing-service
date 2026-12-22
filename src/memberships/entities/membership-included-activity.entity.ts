import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('membership_included_activities')
export class MembershipIncludedActivity {
  @PrimaryColumn('uuid') membershipId!: string;
  @PrimaryColumn('uuid') activityId!: string;
  @Column('uuid') tenantId!: string;
}
