import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `membership_included_activities`: an activity the membership includes, as its plan had it when sold. Written once. */
@Entity('membership_included_activities')
export class MembershipIncludedActivity {
  @PrimaryColumn('uuid') membershipId!: string;
  @PrimaryColumn('uuid') activityId!: string;
  @Column('uuid') tenantId!: string;
}
