// Change requests (phase 3b): who may see and decide a request.
import type { CallerRoles } from '../db.js';
import { inScope, scopeFor } from './authz.js';
import type { EntityMeta } from './catalog.js';

type Meta = Pick<EntityMeta, 'modelCode' | 'code' | 'scopeAttrs'>;
/** The parts of a request visibility depends on; `currentScope` is null only for creates. */
export interface RequestScope { requestedBy: string; scope: (string | null)[]; currentScope: (string | null)[] | null }

/** Not the requester, and the approve scope covers both where the member is and where it would go. */
export function canDecide(caller: CallerRoles, meta: Meta, req: RequestScope): boolean {
  if (req.requestedBy === caller.email) return false;
  const s = scopeFor(caller, meta.modelCode, meta.code, 'approve', meta.scopeAttrs);
  return s !== null && inScope(s, req.scope) && (req.currentScope === null || inScope(s, req.currentScope));
}

export function canSeeRequest(caller: CallerRoles, meta: Meta, req: RequestScope): boolean {
  return req.requestedBy === caller.email || canDecide(caller, meta, req);
}
