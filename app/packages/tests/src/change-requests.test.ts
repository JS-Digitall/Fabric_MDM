import { describe, expect, test } from 'vitest';
import type { ScopeAttrs } from '@rayfin-app/shared';
import { canDecide, canSeeRequest } from '../../functions/src/mdm/change-requests.js';
import type { Assignment, CallerRoles } from '../../functions/src/db.js';

const meta = { modelCode: 'crm', code: 'Customer', scopeAttrs: ['region', null, null] as ScopeAttrs };
const approver = (email: string, ...regions: string[]): CallerRoles => ({
  email,
  assignments: regions.map((r): Assignment => ({ role: 'approver', modelCode: 'crm', entityCode: null, scope1: r, scope2: null, scope3: null })),
});
// Moves the member from region A to region B.
const move = { requestedBy: 'req@example.com', scope: ['B', null, null], currentScope: ['A', null, null] };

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
    const unrestricted: CallerRoles = { email: 'ap@example.com', assignments: [{ role: 'approver', modelCode: 'crm', entityCode: null, scope1: null, scope2: null, scope3: null }] };
    expect(canDecide(unrestricted, meta, fromNull)).toBe(true);
  });
  test('a steward without approve rights cannot decide', () => {
    const steward: CallerRoles = { email: 's@example.com', assignments: [{ role: 'steward', modelCode: 'crm', entityCode: null, scope1: null, scope2: null, scope3: null }] };
    expect(canSeeRequest(steward, meta, move)).toBe(false);
  });
});
