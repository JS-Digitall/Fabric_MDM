/**
 * Browser-safe contracts shared by the data registration package and frontend.
 *
 * Keep each record shape aligned with its decorated runtime entity in
 * `@rayfin-app/data`. This package must stay isomorphic, so do not import the
 * decorated classes here.
 */
export interface ItemRecord {
  id: string;
  title: string;
  notes?: string;
  done: boolean;
  createdAt: Date;
  owner_id: string;
}

// SPIKE S1 (throwaway)
export interface SpikeMemberRecord {
  id: string;
  code: string;
  txt01?: string;
  scope1: string;
  writeGuard: string;
}

export interface SpikeRoleAssignmentRecord {
  id: string;
  userEmail: string;
  role: 'steward' | 'readonly';
  scope1?: string;
}

export type UniversalAppSchema = {
  Item: ItemRecord;
  SpikeMember: SpikeMemberRecord;
  SpikeRoleAssignment: SpikeRoleAssignmentRecord;
};
