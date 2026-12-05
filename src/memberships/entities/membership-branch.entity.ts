import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `membership_branches`: a branch a membership authorizes; removed by deactivating, never deleting. */
@Entity('membership_branches')
export class MembershipBranch {
  @PrimaryColumn('uuid') membershipId!: string;
  @PrimaryColumn('uuid') branchId!: string;
  @Column('uuid') tenantId!: string;
  @Column('boolean', { default: true }) active!: boolean;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
