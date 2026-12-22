import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('membership_branches')
export class MembershipBranch {
  @PrimaryColumn('uuid') membershipId!: string;
  @PrimaryColumn('uuid') branchId!: string;
  @Column('uuid') tenantId!: string;
  @Column('boolean', { default: true }) active!: boolean;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
