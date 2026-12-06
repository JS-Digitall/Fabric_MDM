import { entity, role, set, text, uuid } from '@microsoft/rayfin-core';

// SPIKE S1 (throwaway). Users read only their own assignments; only the seed admin writes them.
@entity()
@role('authenticated', 'read', {
  policy: (claims, item) => claims.email.eq(item.userEmail).or(claims.email.eq('admin@example.com')),
})
@role('authenticated', ['create', 'update', 'delete'], {
  policy: (claims, _item) => claims.email.eq('admin@example.com'),
})
export class SpikeRoleAssignment {
  @uuid() id!: string;
  @text({ max: 254 }) userEmail!: string;
  @set('steward', 'readonly') role!: 'steward' | 'readonly';
  @text({ max: 100, optional: true }) scope1?: string;
}
