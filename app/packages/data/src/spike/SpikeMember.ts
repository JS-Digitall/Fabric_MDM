import { entity, role, text, uuid } from '@microsoft/rayfin-core';

// SPIKE S1 candidate 1: writes are admitted only when the row carries the Function-only guard value.
// shortcut: guard literal comes from build env, falls back to a spike constant; never ship this fallback.
const WRITE_GUARD = process.env.MDM_WRITE_GUARD ?? 'spike-guard-0001';

@entity()
@role('authenticated', 'read', { exclude: ['writeGuard'] })
@role('authenticated', ['create', 'update'], {
  policy: (_claims, item) => item.writeGuard.eq(WRITE_GUARD),
})
export class SpikeMember {
  @uuid() id!: string;
  @text({ max: 100 }) code!: string;
  @text({ max: 400, optional: true }) txt01?: string;
  @text({ max: 100 }) scope1!: string;
  @text({ max: 64 }) writeGuard!: string;
}
