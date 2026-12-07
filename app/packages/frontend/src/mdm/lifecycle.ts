import type { ChangeKind, ChangeState, MemberStatus, Role } from '@rayfin-app/shared';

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

export const KIND_LABEL: Record<ChangeKind, string> = { create: 'Create', update: 'Update', status: 'Status' };
export const STATE_LABEL: Record<ChangeState, string> = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn' };
export const STALE_TEXT = 'The member changed since this request was made';
export const REASON_REQUIRED = 'Give a reason for the rejection';
