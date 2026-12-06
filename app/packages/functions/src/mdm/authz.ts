// Who may do what, on which entity, in which row scope. Pure: callers load the assignments.
import type { Role, ScopeAttrs } from '@rayfin-app/shared';
import type { CallerRoles, SqlContext } from '../db.js';
import type { ScopeGroup } from '../query.js';

export type AccessOp = 'read' | 'write' | 'admin';

// Phase 1: requestor/approver only read; the approval workflow arrives in phase 3.
const GRANTS: Record<AccessOp, ReadonlySet<Role>> = {
  read: new Set(['administrator', 'steward', 'requestor', 'approver', 'readonly']),
  write: new Set(['administrator', 'steward']),
  admin: new Set(['administrator']),
};

const same = (a: string | null, b: string) => a === null || a.toLowerCase() === b.toLowerCase();

/** Host-verified caller email, normalized; never taken from Function input. */
export function callerEmail(ctx: SqlContext): string {
  const raw = (ctx.getClaims() as { email?: unknown }).email;
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!email) throw new Error('Forbidden: no email claim');
  return email;
}

export function canCreateModels(c: CallerRoles): boolean {
  return c.assignments.some((a) => a.role === 'administrator' && a.modelCode === null);
}

/**
 * Scope groups for `op` on `model.entity`, or null when the caller has no access at all.
 * A dimension the entity doesn't define (scopeAttrN NULL) is dropped from each group, so a
 * model-wide scope doesn't hide entities without that dimension. `{}` means unrestricted.
 */
export function scopeFor(c: CallerRoles, model: string, entity: string, op: AccessOp, scopeAttrs: ScopeAttrs): ScopeGroup[] | null {
  const matching = c.assignments.filter((a) => GRANTS[op].has(a.role) && same(a.modelCode, model) && same(a.entityCode, entity));
  if (!matching.length) return null;
  if (op === 'admin') return [{}];
  return matching.map((a) => {
    const g: ScopeGroup = {};
    ([['scope1', a.scope1], ['scope2', a.scope2], ['scope3', a.scope3]] as const).forEach(([k, v], i) => {
      if (v !== null && scopeAttrs[i] !== null) g[k] = v;
    });
    return g;
  });
}

export function requireScope(c: CallerRoles, model: string, entity: string, op: AccessOp, scopeAttrs: ScopeAttrs): ScopeGroup[] {
  const s = scopeFor(c, model, entity, op, scopeAttrs);
  if (!s) throw new Error(`Forbidden: ${op} on ${model}.${entity}`);
  return s;
}
