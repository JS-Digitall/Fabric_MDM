// Derived hierarchies: definition checks and the in-memory tree builder (pure; the loader lives elsewhere).
import type { FieldError, HierarchyDefinition, HierarchyNode, HierarchyParent, HierarchyRow } from '@rayfin-app/shared';
import type { CallerRoles } from '../db.js';
import { scopeFor } from './authz.js';
import type { CatalogModel, EntityMeta } from './catalog.js';
import { fe } from './errors.js';
import { refuse } from './refuse.js';

export const NONE_DEPTH = 100;

/** `up` = attribute pointing to the next level; `self` = recursive attribute (top level only). */
export interface Level { modelCode: string; entityCode: string; up: string | null; self: string | null }
/** One member of a level, already masked by the loader (hidden reference -> null; a hidden `self` also sets `selfHidden`). */
export interface LevelRow { code: string; name: string | null; up: string | null; self: string | null; selfHidden?: boolean }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const bad = (template: string, params: Record<string, string | number> = {}) => fe('steps', 'invalid', template, params);

export function resolveLevels(
  def: unknown, lookup: (model: string, entity: string) => EntityMeta | undefined,
): { levels: Level[] } | { errors: FieldError[] } {
  const d = def as { leaf?: { modelCode?: unknown; entityCode?: unknown }; steps?: unknown } | null;
  if (!d || typeof d.leaf?.modelCode !== 'string' || typeof d.leaf.entityCode !== 'string' || !Array.isArray(d.steps)
    || d.steps.some((s) => typeof (s as { attributeCode?: unknown })?.attributeCode !== 'string')) {
    return { errors: [fe('definition', 'invalid', 'The hierarchy definition is malformed.')] };
  }
  const steps = (d.steps as { attributeCode: string }[]).map((s) => s.attributeCode);
  if (steps.length < 1 || steps.length > 9) return { errors: [bad('A hierarchy needs 1 to 9 steps.')] };
  const levels: Level[] = [];
  let cur = lookup(d.leaf.modelCode, d.leaf.entityCode);
  if (!cur) return { errors: [fe('leaf', 'invalid', 'The leaf entity {entity} does not exist.', { entity: d.leaf.entityCode })] };
  for (let i = 0; i < steps.length; i++) {
    const code = steps[i];
    const attr = cur.attributes.find((a) => a.code === code);
    if (!attr) {
      const why = cur.retiredAttributes.some((a) => a.code === code) ? 'is retired' : 'does not exist';
      return { errors: [bad(`Step {step}: attribute {attribute} of {entity} ${why}.`, { step: i + 1, attribute: code, entity: cur.code })] };
    }
    if (attr.dataType !== 'reference' || !attr.reference) {
      return { errors: [bad('Step {step}: attribute {attribute} of {entity} is not a reference.', { step: i + 1, attribute: code, entity: cur.code })] };
    }
    const next = lookup(attr.reference.modelCode, attr.reference.entityCode);
    if (!next) return { errors: [bad('Step {step}: the entity {attribute} references does not exist.', { step: i + 1, attribute: code })] };
    if (same(next.modelCode, cur.modelCode) && same(next.code, cur.code)) {
      if (i < steps.length - 1) return { errors: [bad('Step {step}: a recursive step must be the last.', { step: i + 1 })] };
      levels.push({ modelCode: cur.modelCode, entityCode: cur.code, up: null, self: code });
      return { levels };
    }
    levels.push({ modelCode: cur.modelCode, entityCode: cur.code, up: code, self: null });
    cur = next;
  }
  levels.push({ modelCode: cur.modelCode, entityCode: cur.code, up: null, self: null });
  return { levels };
}

/** Entity lookup over the loaded catalog; codes match case-insensitively, as the DB collation does. */
export const lookupIn = (models: CatalogModel[]) => (model: string, entity: string): EntityMeta | undefined =>
  models.find((m) => same(m.code, model))?.entities.find((e) => same(e.code, entity));

/** The levels of a stored hierarchy if the caller may read every level's entity, else null (also for a definition that no longer resolves). */
export function readableLevels(caller: CallerRoles, h: HierarchyDefinition, models: CatalogModel[]): Level[] | null {
  const lookup = lookupIn(models);
  const r = resolveLevels(h, lookup);
  if (!('levels' in r)) return null;
  return r.levels.every((l) => scopeFor(caller, l.modelCode, l.entityCode, 'read', lookup(l.modelCode, l.entityCode)!.scopeAttrs) !== null) ? r.levels : null;
}

/** The hierarchies (any model) with a step on `modelCode.entityCode.attributeCode`. */
export function hierarchiesUsing(models: CatalogModel[], modelCode: string, entityCode: string, attributeCode: string): { modelCode: string; code: string }[] {
  const lookup = lookupIn(models);
  return models.flatMap((m) => m.hierarchies.filter((h) => {
    const r = resolveLevels(h, lookup);
    return 'levels' in r && r.levels.some((l) => same(l.modelCode, modelCode) && same(l.entityCode, entityCode)
      && [l.up, l.self].some((a) => a !== null && same(a, attributeCode)));
  }).map((h) => ({ modelCode: m.code, code: h.code })));
}

export interface Tree {
  /** Children of a parent, all of them, sorted level descending then code. `null` = top nodes. */
  children(parent: HierarchyParent): HierarchyNode[];
  /** Whether the (none) node has children. */
  hasNone(): boolean;
  /** Every node once, top level first, with its parent. */
  rows(): HierarchyRow[];
}

type Keyed = { level: number; code: string };
const cmp = (a: Keyed, b: Keyed) => b.level - a.level || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
const key = (level: number, code: string) => `${level}:${code}`;

export function buildTree(levels: Level[], rows: LevelRow[][]): Tree {
  const top = levels.length - 1;
  const byCode = rows.map((rs) => new Map(rs.map((r) => [r.code, r])));
  // parent key (or 'top' / 'none') -> member keys
  const kids = new Map<string, Keyed[]>();
  const parentOf = new Map<string, HierarchyParent>();
  const attach = (pk: string, parent: HierarchyParent, level: number, code: string) => {
    (kids.get(pk) ?? kids.set(pk, []).get(pk)!).push({ level, code });
    parentOf.set(key(level, code), parent);
  };

  // Recursive top: reachable = within NONE_DEPTH of a start, walking down by `self`. Starts are the roots (empty `self`) and the
  // members whose parent is invisible (hidden, out of scope, retired, missing): those sit under (none) but keep their subtrees.
  const reachable = new Set<string>();
  const visibleParent = (r: LevelRow) => r.self !== null && byCode[top].has(r.self);
  if (levels[top].self) {
    const sub = new Map<string, string[]>();
    let frontier: string[] = [];
    for (const r of rows[top]) {
      if (!visibleParent(r)) frontier.push(r.code);
      else (sub.get(r.self!) ?? sub.set(r.self!, []).get(r.self!)!).push(r.code);
    }
    for (let depth = 1; frontier.length && depth <= NONE_DEPTH; depth++) {
      frontier.forEach((c) => reachable.add(c));
      frontier = frontier.flatMap((c) => sub.get(c) ?? []);
    }
  }

  rows.forEach((rs, level) => {
    for (const r of rs) {
      if (level < top) {
        if (r.up !== null && byCode[level + 1].has(r.up)) attach(key(level + 1, r.up), { level: level + 1, code: r.up }, level, r.code);
        else attach('none', 'none', level, r.code);
      } else if (!levels[top].self || (r.self === null && !r.selfHidden)) attach('top', null, level, r.code);
      else if (visibleParent(r) && reachable.has(r.code)) attach(key(top, r.self!), { level: top, code: r.self! }, level, r.code);
      else attach('none', 'none', level, r.code);
    }
  });
  for (const list of kids.values()) list.sort(cmp);

  const node = (k: Keyed): HierarchyNode => ({
    level: k.level, modelCode: levels[k.level].modelCode, entityCode: levels[k.level].entityCode,
    code: k.code, name: byCode[k.level].get(k.code)!.name, hasChildren: kids.has(key(k.level, k.code)),
  });
  const listFor = (p: HierarchyParent) => kids.get(p === null ? 'top' : p === 'none' ? 'none' : key(p.level, p.code)) ?? [];
  return {
    children: (p) => listFor(p).map(node),
    hasNone: () => kids.has('none'),
    rows: () => rows.flatMap((_, level) => [...byCode[level].keys()].map((code) => ({ level, code })))
      .sort(cmp).map((k) => {
        const p = parentOf.get(key(k.level, k.code));
        const n = node(k);
        return {
          level: n.level, modelCode: n.modelCode, entityCode: n.entityCode, code: n.code, name: n.name,
          parentLevel: p && p !== 'none' ? p.level : null, parentCode: p && p !== 'none' ? p.code : null,
        };
      }),
  };
}

export function pageOf<T extends Keyed>(items: T[], pageSize: number, after?: string): { items: T[]; nextCursor: string | null } {
  const size = Math.min(500, Math.max(1, Math.trunc(pageSize) || 1));
  let from = 0;
  if (after) {
    let c: Keyed;
    try {
      c = JSON.parse(Buffer.from(after, 'base64').toString('utf8')) as Keyed;
      if (typeof c.level !== 'number' || typeof c.code !== 'string') throw new Error();
    } catch { throw refuse('Invalid cursor'); }
    from = items.findIndex((i) => cmp(i, c) > 0);
    if (from < 0) from = items.length;
  }
  const page = items.slice(from, from + size);
  const last = page[page.length - 1];
  return {
    items: page,
    nextCursor: from + size < items.length ? Buffer.from(JSON.stringify({ level: last.level, code: last.code })).toString('base64') : null,
  };
}
