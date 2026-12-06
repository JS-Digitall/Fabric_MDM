import type { MemberStatus, Role } from '@rayfin-app/shared';

/** Mirror of the server's TRANSITIONS (functions/src/mdm/validate.ts); the server stays authoritative. */
export const TRANSITIONS: Record<MemberStatus, MemberStatus[]> = {
  draft: ['active', 'retired'],
  active: ['inactive', 'blocked', 'retired'],
  inactive: ['active', 'retired'],
  blocked: ['active', 'retired'],
  retired: [],
};

export const STATUS_LABEL: Record<MemberStatus, string> = {
  draft: 'Draft', active: 'Active', inactive: 'Inactive', blocked: 'Blocked', retired: 'Retired',
};

/** Button text for moving to a status. */
export const MOVE_LABEL: Record<MemberStatus, string> = {
  draft: 'Back to draft', active: 'Activate', inactive: 'Deactivate', blocked: 'Block', retired: 'Retire',
};

export const ROLE_LABEL: Record<Role, string> = {
  administrator: 'Administrator', steward: 'Steward', requestor: 'Requestor', approver: 'Approver', readonly: 'Read-only',
};
