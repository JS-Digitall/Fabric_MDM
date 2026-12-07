import type { AccessGrant, EntityDto } from '@rayfin-app/shared';
import { vi } from 'vitest';
import { catalogFixture } from '../fixtures';

// jsdom has no showModal/close.
HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });

/** The test catalog with Customer scoped by region. */
export function securityCatalog(admin = true) {
  const c = catalogFixture(admin);
  c.models[0].entities[1].scopeAttrs = ['region', null, null];
  return c;
}
export const customer = (c = securityCatalog()): EntityDto => c.models[0].entities[1];

export const grant = (x: Partial<AccessGrant> & Pick<AccessGrant, 'id'>): AccessGrant => ({
  userEmail: 'ann@example.com', role: 'steward', modelCode: 'crm', entityCode: 'Customer', scopes: [null, null, null],
  grantedBy: 'admin@example.com', grantedAt: '2026-01-01T00:00:00.000Z', inherited: false, ...x,
});
