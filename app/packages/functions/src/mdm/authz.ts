// Who may do what, on which entity, in which row scope. Pure: callers load the assignments.
import type { FieldAccess, Role, ScopeAttrs } from '@rayfin-app/shared';
import type { Assignment, CallerRoles, SqlContext } from '../db.js';
import type { ScopeGroup } from '../query.js';
import type { EntityMeta } from './catalog.js';
import { refuse } from './refuse.js';

export type AccessOp = 'read' | 'write' | 'admin' | 'submit' | 'approve';

// write = direct edits; submit = propose a change request (requestors count like stewards for field hints); approve = decide requests.
const GRANTS: Record<AccessOp, ReadonlySet<Role>> = {
  read: new Set(['administrator', 'steward', 'requestor', 'approver', 'readonly']),
  write: new Set(['administrator', 'steward']),
  admin: new Set(['administrator']),
  submit: new Set(['administrator', 'steward', 'requestor']),
  approve: new Set(['administrator', 'approver']),
};

const same = (a: string | null, b: string) => a === null || a.toLowerCase() === b.toLowerCase();

/** Host-verified caller email, normalized; never taken from Function input. */
export function callerEmail(ctx: SqlContext): string {
  const raw = (ctx.getClaims() as { email?: unknown }).email;
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!email) throw refuse('Forbidden: no email claim');
  return email;
}

/** Host-verified caller: normalized email plus the stable Rayfin user id (`sub`) that role assignments bind to. */
export function callerIdentity(ctx: SqlContext): { email: string; userId: string } {
  const email = callerEmail(ctx);
  const sub = (ctx.getClaims() as { sub?: unknown }).sub;
  if (typeof sub !== 'string' || !sub.trim()) throw refuse('Forbidden: no subject claim');
  return { email, userId: sub };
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
  const matching = assignmentsFor(c, model, entity, op);
  if (!matching.length) return null;
  if (op === 'admin') return [{}];
  return matching.map((a) => groupOf(a, scopeAttrs));
}

/** The caller's assignments that grant `op` on `model.entity`. */
function assignmentsFor(c: CallerRoles, model: string, entity: string, op: AccessOp): Assignment[] {
  return c.assignments.filter((a) => GRANTS[op].has(a.role) && same(a.modelCode, model) && same(a.entityCode, entity));
}

/** One assignment's row-scope group; dimensions the entity doesn't define are dropped. */
function groupOf(a: Assignment, scopeAttrs: ScopeAttrs): ScopeGroup {
  const g: ScopeGroup = {};
  ([['scope1', a.scope1], ['scope2', a.scope2], ['scope3', a.scope3]] as const).forEach(([k, v], i) => {
    if (v !== null && scopeAttrs[i] !== null) g[k] = v;
  });
  return g;
}

export function requireScope(c: CallerRoles, model: string, entity: string, op: AccessOp, scopeAttrs: ScopeAttrs): ScopeGroup[] {
  const s = scopeFor(c, model, entity, op, scopeAttrs);
  if (!s) throw refuse(`Forbidden: ${op} on ${model}.${entity}`);
  return s;
}

/** Same rule as the SQL scope predicate, whose collation ignores case. */
export function inScope(scope: ScopeGroup[], rowScope: (string | null)[]): boolean {
  const eq = (a: string | null | undefined, b: string | null) => (a ?? null) === b || (a != null && b != null && a.toLowerCase() === b.toLowerCase());
  return scope.some((g) => Object.entries(g).every(([k, v]) => eq(rowScope[Number(k.slice(5)) - 1], v)));
}

export interface AttributeRule { attributeCode: string; role: Role; access: FieldAccess }
export interface FieldPolicy {
  read: Map<string, ScopeGroup[]>;   // attribute code -> groups in which the caller may read it ([] = never)
  write: Map<string, ScopeGroup[]>;  // attribute code -> groups in which the caller may write it
  readEverywhere: Set<string>;       // readable in every group the caller reads the entity through
}

export function defaultAccess(role: Role, isSensitive: boolean): FieldAccess {
  if (isSensitive) return 'none';
  return GRANTS.write.has(role) || GRANTS.submit.has(role) ? 'write' : 'read';
}

export function fieldPolicy(
  c: CallerRoles, meta: Pick<EntityMeta, 'modelCode' | 'code' | 'scopeAttrs' | 'attributes'>, rules: AttributeRule[],
): FieldPolicy {
  const override = new Map(rules.map((r) => [`${r.attributeCode.toLowerCase()}|${r.role}`, r.access]));
  const scopeCodes = new Set(meta.scopeAttrs.filter((x): x is string => x !== null).map((x) => x.toLowerCase()));
  const read = new Map<string, ScopeGroup[]>();
  const write = new Map<string, ScopeGroup[]>();
  const assignments = assignmentsFor(c, meta.modelCode, meta.code, 'read');
  for (const att of meta.attributes) { read.set(att.code, []); write.set(att.code, []); }
  for (const a of assignments) {
    const g = groupOf(a, meta.scopeAttrs);
    for (const att of meta.attributes) {
      const isScope = scopeCodes.has(att.code.toLowerCase());
      // Overrides left on an attribute that later became a scope dimension are invisible in the UI: ignore them.
      const access = (isScope ? undefined : override.get(`${att.code.toLowerCase()}|${a.role}`)) ?? defaultAccess(a.role, att.isSensitive);
      if (access !== 'none' || isScope) read.get(att.code)!.push(g);
      if (access === 'write' && (GRANTS.write.has(a.role) || GRANTS.submit.has(a.role))) write.get(att.code)!.push(g);
    }
  }
  // Compare distinct row groups, not grants: two roles on the same rows are one group.
  const distinct = (gs: ScopeGroup[]) => new Set(gs.map((g) => JSON.stringify(g))).size;
  const allGroups = distinct(assignments.map((a) => groupOf(a, meta.scopeAttrs)));
  const readEverywhere = new Set([...read].filter(([, gs]) => assignments.length > 0 && distinct(gs) === allGroups).map(([k]) => k));
  return { read, write, readEverywhere };
}

const within = (m: Map<string, ScopeGroup[]>, rowScope: (string | null)[]) =>
  new Set([...m].filter(([, gs]) => inScope(gs, rowScope)).map(([k]) => k));
/** Codes readable on a row with that scope. */
export const readableIn = (p: FieldPolicy, rowScope: (string | null)[]): Set<string> => within(p.read, rowScope);
export const writableIn = (p: FieldPolicy, rowScope: (string | null)[]): Set<string> => within(p.write, rowScope);

export function bestAccess(p: FieldPolicy, code: string): FieldAccess {
  if (p.write.get(code)?.length) return 'write';
  return p.read.get(code)?.length ? 'read' : 'none';
}

export interface AdminReach { global: boolean; models: Set<string>; entities: Set<string> }

export function adminReach(c: CallerRoles): AdminReach {
  const r: AdminReach = { global: false, models: new Set(), entities: new Set() };
  for (const a of c.assignments) {
    if (a.role !== 'administrator') continue;
    if (a.modelCode === null) r.global ||= a.entityCode === null;
    else if (a.entityCode === null) r.models.add(a.modelCode.toLowerCase());
    else r.entities.add(`${a.modelCode}.${a.entityCode}`.toLowerCase());
  }
  return r;
}

export function canManage(r: AdminReach, modelCode: string | null, entityCode: string | null): boolean {
  if (r.global) return true;
  if (modelCode === null) return false;
  const m = modelCode.toLowerCase();
  return r.models.has(m) || (entityCode !== null && r.entities.has(`${m}.${entityCode}`.toLowerCase()));
}
