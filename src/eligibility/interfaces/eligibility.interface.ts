/** C33: what a client's active membership lets them book (014 contracts/internal-contracts.md). */
export interface Eligibility {
  active: boolean;
  membershipId: string | null;
  endDate: string | null;
  authorizedBranchIds: string[];
  includedActivityIds: string[];
}
