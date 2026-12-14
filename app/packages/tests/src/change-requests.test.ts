import { describe, expect, test } from 'vitest';
import type { ScopeAttrs } from '@rayfin-app/shared';
import { canDecide, canSeeRequest, isRequester } from '../../functions/src/mdm/change-requests.js';
import type { Assignment, CallerRoles } from '../../functions/src/db.js';

const meta = { modelCode: 'crm', code: 'Customer', scopeAttrs: ['region', null, null] as ScopeAttrs };
const approver = (email: string, ...regions: string[]): CallerRoles => ({
  email, userId: `id-${email}`,
  assignments: regions.map((r): Assignment => ({ role: 'approver', modelCode: 'crm', entityCode: null, scope1: r, scope2: null, scope3: null })),
});
// Moves the member from region A to region B.
const move = { requestedBy: 'req@example.com', requestedById: null, scope: ['B', null, null], currentScope: ['A', null, null] };

describe('change request visibility', () => {
  test('the requester sees their own request but cannot decide it', () => {
    const self = approver('req@example.com', 'A', 'B');
    expect(canSeeRequest(self, meta, move)).toBe(true);
    expect(canDecide(self, meta, move)).toBe(false);
  });
  test('an approver of A only does not see a move from A to B', () => {
    expect(canSeeRequest(approver('ap@example.com', 'A'), meta, move)).toBe(false);
    expect(canSeeRequest(approver('ap@example.com', 'B'), meta, move)).toBe(false);
  });
  test('an approver of both sees and decides it', () => {
    expect(canDecide(approver('ap@example.com', 'A', 'B'), meta, move)).toBe(true);
    expect(canSeeRequest(approver('ap@example.com', 'A', 'B'), meta, move)).toBe(true);
  });
  test('a create (no current scope) needs only the proposed scope', () => {
    expect(canDecide(approver('ap@example.com', 'B'), meta, { ...move, currentScope: null })).toBe(true);
  });
  test('an update moving a member from no region to B needs the null scope covered too', () => {
    const fromNull = { ...move, currentScope: [null, null, null] };
    expect(canDecide(approver('ap@example.com', 'B'), meta, fromNull)).toBe(false);
    expect(canSeeRequest(approver('ap@example.com', 'B'), meta, fromNull)).toBe(false);
    const unrestricted: CallerRoles = { email: 'ap@example.com', userId: 'ap', assignments: [{ role: 'approver', modelCode: 'crm', entityCode: null, scope1: null, scope2: null, scope3: null }] };
    expect(canDecide(unrestricted, meta, fromNull)).toBe(true);
  });
  test('a steward without approve rights cannot decide', () => {
    const steward: CallerRoles = { email: 's@example.com', userId: 's', assignments: [{ role: 'steward', modelCode: 'crm', entityCode: null, scope1: null, scope2: null, scope3: null }] };
    expect(canSeeRequest(steward, meta, move)).toBe(false);
  });
});

describe('isRequester', () => {
  const me = { email: 'new@example.com', userId: 'sub-a' };
  test('a stored user id decides, whatever the email', () => {
    expect(isRequester(me, { requestedBy: 'old@example.com', requestedById: 'sub-a' })).toBe(true);
    expect(isRequester(me, { requestedBy: 'new@example.com', requestedById: 'sub-b' })).toBe(false);
  });
  test('without a stored user id (pre-1.1) it falls back to the email', () => {
    expect(isRequester(me, { requestedBy: 'new@example.com', requestedById: null })).toBe(true);
    expect(isRequester(me, { requestedBy: 'old@example.com', requestedById: null })).toBe(false);
  });
  test('after an email change the requester still cannot decide their own request', () => {
    const self = { ...approver('new@example.com', 'A', 'B'), userId: 'sub-a' };
    expect(canDecide(self, meta, { ...move, requestedBy: 'old@example.com', requestedById: 'sub-a' })).toBe(false);
  });
});
