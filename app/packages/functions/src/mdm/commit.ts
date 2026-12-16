// Commit preconditions (E12): pure, from counts the commit gathers inside its transaction. All errors at once, field = the object's code.
import type { FieldError } from '@rayfin-app/shared';
import { fe } from './errors.js';

export interface CommitFacts {
  locked: boolean;
  /** Counts over non-retired members; `hasRules` = at least one enabled business rule; `stale` = never validated or rules changed since. */
  entities: { code: string; warnings: number; notValidated: number; hasRules: boolean; members: number; stale: boolean }[];
  /** `sensitive`: the step attribute as `entity.attribute`; `tableHeldBy`: who else holds the pub table. */
  hierarchies: { code: string; sensitive: string | null; tableHeldBy: string | null }[];
  entityTablesHeldBy: { code: string; heldBy: string | null }[];
}

const held = (code: string, holder: string) => fe(code, 'conflict', '{code}: its publication table already holds releases of {holder}', { code, holder });

export function commitErrors(f: CommitFacts): FieldError[] {
  if (!f.locked) return [fe('modelCode', 'invalid', 'Lock the model before committing')];
  const e: FieldError[] = [];
  for (const x of f.entities) {
    // Stored warnings can outlive a deleted or disabled rule, so they block every entity.
    if (x.warnings) e.push(fe(x.code, 'invalid', '{entity}: {n} members with warnings', { entity: x.code, n: x.warnings }));
    if (x.hasRules && x.members) {
      if (x.notValidated) e.push(fe(x.code, 'invalid', '{entity}: {n} members not validated', { entity: x.code, n: x.notValidated }));
      if (x.stale) e.push(fe(x.code, 'invalid', '{entity}: rules changed since the last validate all', { entity: x.code }));
    }
  }
  for (const t of f.entityTablesHeldBy) if (t.heldBy) e.push(held(t.code, t.heldBy));
  for (const h of f.hierarchies) {
    if (h.sensitive) e.push(fe(h.code, 'invalid', '{hierarchy}: attribute {attribute} is sensitive, so the hierarchy cannot be published', { hierarchy: h.code, attribute: h.sensitive }));
    if (h.tableHeldBy) e.push(held(h.code, h.tableHeldBy));
  }
  return e;
}
