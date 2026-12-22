import type { MembershipView } from '../../memberships/interfaces/membership-view.interface';

export interface ClientMembership {
  readonly active: (MembershipView & { readonly branches: { readonly id: string; readonly name: string | null }[] }) | null;
  readonly lastEnded: { readonly planName: string; readonly endedAt: string } | null;
}
