import { describe, expect, test } from 'vitest';
import type { AttributeDto, ScopeAttrs } from '@rayfin-app/shared';
import { adminReach, bestAccess, callerEmail, callerIdentity, canCreateModels, canManage, defaultAccess, fieldPolicy, readableIn, requireScope, scopeFor, writableIn } from '../../functions/src/mdm/authz.js';
import type { Assignment, CallerRoles, SqlContext } from '../../functions/src/db.js';

const a = (x: Partial<Assignment> & Pick<Assignment, 'role'>): Assignment =>
  ({ modelCode: null, entityCode: null, scope1: null, scope2: null, scope3: null, ...x });
const caller = (...assignments: Assignment[]): CallerRoles => ({ email: 'u@example.com', userId: 'u-1', assignments });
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
  test('requestor submits, approver approves; neither writes', () => {
    const r = caller(a({ role: 'requestor', scope1: 'EMEA' })), ap = caller(a({ role: 'approver' }));
    expect(scopeFor(r, 'crm', 'Customer', 'submit', REGION_SCOPE)).toEqual([{ scope1: 'EMEA' }]);
    expect(scopeFor(r, 'crm', 'Customer', 'write', REGION_SCOPE)).toBeNull();
    expect(scopeFor(ap, 'crm', 'Customer', 'approve', NO_SCOPE)).toEqual([{}]);
    expect(scopeFor(ap, 'crm', 'Customer', 'submit', NO_SCOPE)).toBeNull();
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
    // Every Function resolves its caller through callerEmail first, so this refuses them all.
    for (const claims of [{}, { email: '   ' }, { email: null }, { email: 42 }]) expect(() => callerEmail(ctx(claims))).toThrow('Forbidden: no email claim');
  });
  test('callerIdentity reads sub and a normalized email', () => {
    expect(callerIdentity(ctx({ sub: 'u-1', email: ' A@Example.com ' }))).toEqual({ email: 'a@example.com', userId: 'u-1' });
  });
  test('refuses a token without sub', () => {
    for (const sub of [undefined, '', '  ', null, 42]) expect(() => callerIdentity(ctx({ sub, email: 'a@example.com' }))).toThrow('Forbidden: no subject claim');
    expect(() => callerIdentity(ctx({ sub: 'u-1' }))).toThrow('Forbidden: no email claim');
  });
});

describe('fieldPolicy', () => {
  const attr = (code: string, isSensitive = false) => ({ code, isSensitive }) as Partial<AttributeDto> as AttributeDto;
  const meta = { modelCode: 'crm', code: 'Customer', scopeAttrs: ['region', null, null] as ScopeAttrs, attributes: [attr('region'), attr('salary', true)] };

  test('defaults', () => {
    expect(defaultAccess('steward', false)).toBe('write');
    expect(defaultAccess('readonly', false)).toBe('read');
    expect(defaultAccess('administrator', true)).toBe('none');
  });
  test('override replaces default', () => {
    const p = fieldPolicy(caller(a({ role: 'readonly' })), meta, [{ attributeCode: 'salary', role: 'readonly', access: 'read' }]);
    expect(p.read.get('salary')).toHaveLength(1);
    expect(bestAccess(p, 'salary')).toBe('read');
  });
  test('write needs a write role', () => {
    const p = fieldPolicy(caller(a({ role: 'readonly' })), meta, [{ attributeCode: 'salary', role: 'readonly', access: 'write' }]);
    expect(p.write.get('salary')).toEqual([]);
  });
  test('requestor: non-sensitive writable in its group, sensitive not unless a rule says write', () => {
    const c = caller(a({ role: 'requestor', scope1: 'EMEA' }));
    expect(defaultAccess('requestor', false)).toBe('write');
    const p = fieldPolicy(c, meta, []);
    expect(writableIn(p, ['EMEA', null, null]).has('region')).toBe(true);
    expect(p.write.get('salary')).toEqual([]);
    const q = fieldPolicy(c, meta, [{ attributeCode: 'salary', role: 'requestor', access: 'write' }]);
    expect(writableIn(q, ['EMEA', null, null]).has('salary')).toBe(true);
  });
  test('mixed scopes', () => {
    const c = caller(a({ role: 'steward', scope1: 'EMEA' }), a({ role: 'readonly' }));
    const p = fieldPolicy(c, meta, [{ attributeCode: 'salary', role: 'steward', access: 'read' }]);
    expect(readableIn(p, ['EMEA', null, null]).has('salary')).toBe(true);
    expect(readableIn(p, ['APAC', null, null]).has('salary')).toBe(false);
    expect(p.readEverywhere.has('salary')).toBe(false);
    expect(p.readEverywhere.has('region')).toBe(true);
  });
  test('readEverywhere counts groups, not grants', () => {
    // Two roles on the same rows: the steward reads salary there, so the caller reads it everywhere they can.
    const p = fieldPolicy(caller(a({ role: 'readonly' }), a({ role: 'steward' })), meta, [
      { attributeCode: 'salary', role: 'steward', access: 'read' },
    ]);
    expect(p.readEverywhere.has('salary')).toBe(true);
  });
  test('a stale override on a scope attribute is ignored (role default applies)', () => {
    const p = fieldPolicy(caller(a({ role: 'steward' })), meta, [{ attributeCode: 'region', role: 'steward', access: 'read' }]);
    expect(bestAccess(p, 'region')).toBe('write');
  });
});

describe('writableIn', () => {
  test('steward write override in a scoped group', () => {
    const meta = { modelCode: 'crm', code: 'Customer', scopeAttrs: ['region', null, null] as ScopeAttrs, attributes: [{ code: 'salary', isSensitive: true } as Partial<AttributeDto> as AttributeDto] };
    const p = fieldPolicy(caller(a({ role: 'steward', scope1: 'EMEA' })), meta, [{ attributeCode: 'salary', role: 'steward', access: 'write' }]);
    expect(writableIn(p, ['EMEA', null, null]).has('salary')).toBe(true);
    expect(writableIn(p, ['APAC', null, null]).has('salary')).toBe(false);
  });
});

describe('adminReach', () => {
  test('global, model and entity administrators', () => {
    const g = adminReach(caller(a({ role: 'administrator' })));
    expect(canManage(g, null, null)).toBe(true);
    const m = adminReach(caller(a({ role: 'administrator', modelCode: 'crm' })));
    expect(canManage(m, 'crm', null)).toBe(true);
    expect(canManage(m, 'CRM', 'Customer')).toBe(true);
    expect(canManage(m, null, null)).toBe(false);
    expect(canManage(m, 'hr', null)).toBe(false);
    const e = adminReach(caller(a({ role: 'administrator', modelCode: 'crm', entityCode: 'Customer' })));
    expect(canManage(e, 'crm', 'Customer')).toBe(true);
    expect(canManage(e, 'crm', null)).toBe(false);
    expect(canManage(e, 'crm', 'Region')).toBe(false);
  });
});
