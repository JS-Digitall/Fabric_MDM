import { describe, expect, test } from 'vitest';
import type { ScopeAttrs } from '@rayfin-app/shared';
import { callerEmail, canCreateModels, requireScope, scopeFor } from '../../functions/src/mdm/authz.js';
import type { Assignment, CallerRoles, SqlContext } from '../../functions/src/db.js';

const a = (x: Partial<Assignment> & Pick<Assignment, 'role'>): Assignment =>
  ({ modelCode: null, entityCode: null, scope1: null, scope2: null, scope3: null, ...x });
const caller = (...assignments: Assignment[]): CallerRoles => ({ email: 'u@example.com', assignments });
const NO_SCOPE: ScopeAttrs = [null, null, null];
const REGION_SCOPE: ScopeAttrs = ['region', null, null];

describe('scopeFor', () => {
  test('steward on model A gets nothing on model B', () => {
    expect(scopeFor(caller(a({ role: 'steward', modelCode: 'A' })), 'B', 'Customer', 'write', NO_SCOPE)).toBeNull();
  });
  test('steward scoped EMEA on an entity without scopeAttr1 is unrestricted there', () => {
    expect(scopeFor(caller(a({ role: 'steward', modelCode: 'crm', scope1: 'EMEA' })), 'crm', 'Region', 'write', NO_SCOPE)).toEqual([{}]);
  });
  test('steward scoped EMEA on an entity with scopeAttr1 gets [{scope1:EMEA}]', () => {
    expect(scopeFor(caller(a({ role: 'steward', modelCode: 'crm', scope1: 'EMEA' })), 'crm', 'Customer', 'write', REGION_SCOPE))
      .toEqual([{ scope1: 'EMEA' }]);
  });
  test('two assignments add up', () => {
    const c = caller(a({ role: 'steward', scope1: 'EMEA' }), a({ role: 'steward', scope1: 'APAC' }));
    expect(scopeFor(c, 'crm', 'Customer', 'read', REGION_SCOPE)).toEqual([{ scope1: 'EMEA' }, { scope1: 'APAC' }]);
  });
  test('readonly can read but not write', () => {
    const c = caller(a({ role: 'readonly' }));
    expect(scopeFor(c, 'crm', 'Customer', 'read', NO_SCOPE)).toEqual([{}]);
    expect(scopeFor(c, 'crm', 'Customer', 'write', NO_SCOPE)).toBeNull();
  });
  test('requestor and approver are read-only in phase 1', () => {
    for (const role of ['requestor', 'approver'] as const) {
      expect(scopeFor(caller(a({ role })), 'crm', 'Customer', 'read', NO_SCOPE)).toEqual([{}]);
      expect(scopeFor(caller(a({ role })), 'crm', 'Customer', 'write', NO_SCOPE)).toBeNull();
    }
  });
  test('entity-level administrator can admin that entity only, cannot create models', () => {
    const c = caller(a({ role: 'administrator', modelCode: 'crm', entityCode: 'Customer', scope1: 'EMEA' }));
    expect(scopeFor(c, 'crm', 'Customer', 'admin', REGION_SCOPE)).toEqual([{}]);
    expect(scopeFor(c, 'crm', 'Region', 'admin', NO_SCOPE)).toBeNull();
    expect(canCreateModels(c)).toBe(false);
    expect(canCreateModels(caller(a({ role: 'administrator' })))).toBe(true);
  });
  test('model codes match case-insensitively', () => {
    expect(scopeFor(caller(a({ role: 'steward', modelCode: 'CRM', entityCode: 'customer' })), 'crm', 'Customer', 'write', NO_SCOPE)).toEqual([{}]);
  });
  test('requireScope throws Forbidden when there is no access', () => {
    expect(() => requireScope(caller(), 'crm', 'Customer', 'read', NO_SCOPE)).toThrow(/forbidden/i);
  });
});

describe('callerEmail', () => {
  const ctx = (claims: Record<string, unknown>) => ({ getClaims: () => claims }) as unknown as SqlContext;
  test('callerEmail trims and lower-cases; missing claim throws Forbidden', () => {
    expect(callerEmail(ctx({ email: '  Steward@Example.COM ' }))).toBe('steward@example.com');
    expect(() => callerEmail(ctx({}))).toThrow(/forbidden/i);
    expect(() => callerEmail(ctx({ email: '   ' }))).toThrow(/forbidden/i);
  });
});
