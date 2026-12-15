import type { MembershipView } from '../../memberships/interfaces/membership-view.interface';

/** The client's own membership (013 FR-021): the recorded figures, and the branch names they may train at. */
export interface ClientMembership {
  readonly active: (MembershipView & { readonly branches: { readonly id: string; readonly name: string | null }[] }) | null;
  readonly lastEnded: { readonly planName: string; readonly endedAt: string } | null;
}
