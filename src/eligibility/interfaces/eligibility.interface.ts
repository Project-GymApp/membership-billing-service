export interface Eligibility {
  active: boolean;
  membershipId: string | null;
  endDate: string | null;
  authorizedBranchIds: string[];
  includedActivityIds: string[];
}
