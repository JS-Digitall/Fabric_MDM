// Configuration packages (B-31): export a model design from one environment and plan its import into another.
// Pure: no I/O. The runner turns a plan into ordinary Function calls.
import type { BusinessRuleDto, CatalogDto, HierarchyDefinition, RuleDefinition, DataType, DuplicateRuleField, EntityRef, FieldAccess, FieldRule, MdmFunctionsSchema, MemberValue, Role, ScopeAttrs } from '@rayfin-app/shared';

export const FORMAT = 'fabric-mdm-config';
export const VERSION = 1;

export interface ConfigAttribute {
  code: string; name: string; dataType: DataType; length: number | null; precision: number | null; scale: number | null;
  mandatory: boolean; defaultValue: string | null; displayOrder: number; displayWidth: number | null; description: string | null;
  reference: EntityRef | null; isSensitive: boolean;
}
export interface ConfigMember { code: string; name: string | null; values: Record<string, MemberValue> }
export interface ConfigEntity {
  code: string; name: string; description: string | null; isReference: boolean; editMode: 'direct' | 'approval'; scopeAttrs: ScopeAttrs;
  attributes: ConfigAttribute[];
  /** Only rules that differ from the defaults. */
  fieldAccess: { attributeCode: string; role: Role; access: FieldAccess }[];
  duplicateRules: { name: string; fields: DuplicateRuleField[] }[];
  /** Absent when the entity has none; matched by name on import. */
  businessRules?: { name: string; description: string | null; enabled: boolean; priority: number; definition: RuleDefinition }[];
  /** Reference entities only, and only when exported with reference data. */
  members?: ConfigMember[];
}
export interface ConfigHierarchy extends HierarchyDefinition { code: string; name: string; description: string | null }
export interface ConfigModel {
  code: string; name: string; description: string | null; entities: ConfigEntity[];
  /** Absent when the model has none; matched by code on import. */
  hierarchies?: ConfigHierarchy[];
}
export interface ConfigPackage { format: typeof FORMAT; version: typeof VERSION; exportedAt: string; models: ConfigModel[] }

export type Step = { fn: keyof MdmFunctionsSchema; input: unknown; why: string };
export interface Plan { steps: Step[]; conflicts: string[]; notes: string[] }
/** `rules` is keyed by `model.entity`, as getFieldAccess returns them. */
export interface TargetState { catalog: CatalogDto; rules: Record<string, FieldRule[]>; businessRules?: Record<string, BusinessRuleDto[]> }

const n = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
/** Every attribute a rule names: any `field` key, in conditions, actions and operands. */
const fieldsOf = (x: unknown): string[] => Array.isArray(x) ? x.flatMap(fieldsOf)
  : x && typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => (k === 'field' && typeof v === 'string' ? [v] : fieldsOf(v))) : [];
const sameName = (a: { name: string }, b: { name: string }) => a.name.toLowerCase() === b.name.toLowerCase();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const hierarchyOf = (h: ConfigHierarchy): ConfigHierarchy => ({ code: h.code, name: h.name, description: h.description, leaf: h.leaf, steps: h.steps });

export function buildPackage(catalog: CatalogDto, rules: Record<string, FieldRule[]>, members?: Record<string, ConfigMember[]>, now = new Date(), businessRules: Record<string, BusinessRuleDto[]> = {}): ConfigPackage {
  return {
    format: FORMAT, version: VERSION, exportedAt: now.toISOString(),
    models: catalog.models.map((m) => ({
      code: m.code, name: m.name, description: m.description,
      ...(m.hierarchies?.length ? { hierarchies: m.hierarchies.map(hierarchyOf) } : {}),
      entities: m.entities.map((e) => {
        const key = `${m.code}.${e.code}`;
        const entity: ConfigEntity = {
          code: e.code, name: e.name, description: e.description, isReference: e.isReference, editMode: e.editMode, scopeAttrs: e.scopeAttrs,
          attributes: [...e.attributes].sort((a, b) => a.displayOrder - b.displayOrder).map((a) => ({
            code: a.code, name: a.name, dataType: a.dataType, length: n(a.length), precision: n(a.precision), scale: n(a.scale),
            mandatory: a.mandatory, defaultValue: a.defaultValue, displayOrder: a.displayOrder, displayWidth: a.displayWidth,
            description: a.description, reference: a.reference, isSensitive: a.isSensitive,
          })),
          fieldAccess: (rules[key] ?? []).filter((r) => !r.isDefault).map((r) => ({ attributeCode: r.attributeCode, role: r.role, access: r.access })),
          duplicateRules: e.duplicateRules.map((r) => ({ name: r.name, fields: r.fields })),
        };
        if (businessRules[key]?.length) {
          entity.businessRules = businessRules[key].map((r) => ({ name: r.name, description: r.description, enabled: r.enabled, priority: r.priority, definition: r.definition }));
        }
        if (e.isReference && members?.[key]) entity.members = members[key];
        return entity;
      }),
    })),
  };
}

export function validatePackage(x: unknown): ConfigPackage {
  const p = x as Partial<ConfigPackage> | null;
  if (!p || p.format !== FORMAT) throw new Error(`Not a configuration package: format must be "${FORMAT}"`);
  if (p.version !== VERSION) throw new Error(`Unsupported package version ${String(p.version)}; this tool reads version ${VERSION}`);
  if (!Array.isArray(p.models)) throw new Error('Invalid package: models must be a list');
  return p as ConfigPackage;
}

/** Ordered Function calls that make the target match the package, additively. Reference data is not planned here. */
/** Reference entities whose exported rows can be imported: none of their columns is retired in the target. */
export function referenceToImport(pkg: ConfigPackage, target: TargetState): { m: ConfigModel; e: ConfigEntity }[] {
  const retired = (m: string, e: string) => target.catalog.models.find((x) => x.code === m)?.entities.find((x) => x.code === e)?.retired ?? [];
  return pkg.models.flatMap((m) => m.entities.filter((e) => e.isReference && e.members?.length).map((e) => ({ m, e })))
    .filter(({ m, e }) => !retired(m.code, e.code).some((r) => e.members!.some((x) => r.code in x.values)));
}

export function planConfig(pkg: ConfigPackage, target: TargetState): Plan {
  const plan: Plan = { steps: [], conflicts: [], notes: [] };
  const step = (fn: Step['fn'], input: unknown, why: string) => plan.steps.push({ fn, input, why });
  const tModels = new Map(target.catalog.models.map((m) => [m.code, m]));
  const tEntity = (m: string, e: string) => tModels.get(m)?.entities.find((x) => x.code === e);
  const entities = pkg.models.flatMap((m) => m.entities.map((e) => ({ m, e, t: tEntity(m.code, e.code), ref: { modelCode: m.code, entityCode: e.code }, where: `${m.code}.${e.code}` })));

  for (const m of pkg.models) {
    const t = tModels.get(m.code);
    if (!t) step('createModel', { code: m.code, name: m.name, ...(m.description ? { description: m.description } : {}) }, `model ${m.code} is missing`);
    else if (t.name !== m.name || t.description !== m.description) plan.conflicts.push(`${m.code}: model name or description differs (kept as is)`);
  }
  // Every entity before any attribute, so references across entities and models resolve.
  for (const { e, t, ref, where } of entities) {
    if (!t) {
      step('createEntity', { modelCode: ref.modelCode, code: e.code, name: e.name, ...(e.description ? { description: e.description } : {}), isReference: e.isReference },
        `entity ${where} is missing`);
    } else if (t.name !== e.name || t.description !== e.description || t.isReference !== e.isReference) {
      plan.conflicts.push(`${where}: entity name, description or reference flag differs (kept as is)`);
    }
  }
  for (const { e, t, ref, where: w } of entities) {
    for (const a of [...e.attributes].sort((x, y) => x.displayOrder - y.displayOrder)) {
      const ta = t?.attributes.find((x) => x.code === a.code);
      const where = `${w}.${a.code}`;
      if (t?.retired?.some((x) => x.code === a.code)) { plan.conflicts.push(`${where}: retired in the target (restore it there first)`); continue; }
      if (!ta) { step('addAttribute', { ...ref, attribute: a }, `attribute ${where} is missing`); continue; }
      if (ta.dataType !== a.dataType || n(ta.length) !== a.length || n(ta.precision) !== a.precision || n(ta.scale) !== a.scale
        || !same(ta.reference, a.reference) || ta.mandatory !== a.mandatory || ta.defaultValue !== a.defaultValue) {
        plan.conflicts.push(`${where}: data type, size, reference, mandatory flag or default differs (kept as is)`);
        continue;
      }
      const change: Record<string, unknown> = {};
      if (ta.name !== a.name) change.name = a.name;
      if (a.description !== null && ta.description !== a.description) change.description = a.description;
      if (ta.displayOrder !== a.displayOrder) change.displayOrder = a.displayOrder;
      if (ta.displayWidth !== a.displayWidth) change.displayWidth = a.displayWidth;
      if (ta.isSensitive !== a.isSensitive) change.isSensitive = a.isSensitive;
      if (Object.keys(change).length) step('updateAttribute', { ...ref, code: a.code, ...change }, `${where}: ${Object.keys(change).join(', ')} differ${change.isSensitive ? '; its values in published releases are removed for good' : ''}`);
    }
  }
  const importable = referenceToImport(pkg, target);
  for (const { e, t, ref, where } of entities) {
    // A step that names an attribute retired in the target would fail there and stop the import half-applied.
    const gone = (code: string | null) => !!code && !!t?.retired?.some((x) => x.code === code);
    if (!same(t?.scopeAttrs ?? [null, null, null], e.scopeAttrs)) {
      if (e.scopeAttrs.some(gone)) plan.conflicts.push(`${where}: scope dimensions name an attribute retired in the target (kept as is)`);
      else step('setScopeAttrs', { ...ref, scopeAttrs: e.scopeAttrs }, `${where}: scope dimensions differ`);
    }
    if ((t?.editMode ?? 'direct') !== e.editMode) step('setEditMode', { ...ref, editMode: e.editMode }, `${where}: edit mode differs`);

    const tRules = (target.rules[where] ?? []).filter((r) => !r.isDefault);
    for (const r of e.fieldAccess) {
      if (gone(r.attributeCode)) { plan.conflicts.push(`${where}.${r.attributeCode}: field access for ${r.role} not set (retired in the target)`); continue; }
      if (!tRules.some((x) => x.attributeCode === r.attributeCode && x.role === r.role && x.access === r.access)) {
        step('setFieldAccess', { ...ref, ...r }, `${where}.${r.attributeCode}: field access for ${r.role} differs`);
      }
    }
    for (const r of tRules) {
      if (gone(r.attributeCode)) continue;
      if (!e.fieldAccess.some((x) => x.attributeCode === r.attributeCode && x.role === r.role)) {
        step('setFieldAccess', { ...ref, attributeCode: r.attributeCode, role: r.role, access: null }, `${where}.${r.attributeCode}: back to the default for ${r.role}`);
      }
    }

    const tDup = t?.duplicateRules ?? [];
    for (const r of e.duplicateRules) {
      if (r.fields.some((f) => gone(f.field))) { plan.conflicts.push(`${where}: duplicate rule "${r.name}" uses an attribute retired in the target (not saved)`); continue; }
      const tr = tDup.find((x) => x.name === r.name);
      if (!tr) step('saveDuplicateRule', { ...ref, name: r.name, fields: r.fields }, `${where}: duplicate rule "${r.name}" is missing`);
      else if (!same(tr.fields, r.fields)) step('saveDuplicateRule', { ...ref, id: tr.id, name: r.name, fields: r.fields }, `${where}: duplicate rule "${r.name}" differs`);
    }
    const tBr = target.businessRules?.[where] ?? [];
    for (const r of e.businessRules ?? []) {
      if (fieldsOf(r.definition).some(gone)) { plan.conflicts.push(`${where}: business rule "${r.name}" uses an attribute retired in the target (not saved)`); continue; }
      const tr = tBr.find((x) => sameName(x, r)); // the database compares names ignoring case
      if (!tr) step('saveBusinessRule', { ...ref, ...r }, `${where}: business rule "${r.name}" is missing`);
      else if (!same({ ...r, description: n(r.description) }, { name: tr.name, description: tr.description, enabled: tr.enabled, priority: tr.priority, definition: tr.definition })) {
        step('saveBusinessRule', { ...ref, id: tr.id, ...r }, `${where}: business rule "${r.name}" differs`);
      }
    }
    for (const r of tBr) if (!e.businessRules?.some((x) => sameName(x, r))) plan.notes.push(`${where}: business rule "${r.name}" is only in the target (kept)`);
    if (e.isReference && e.members?.length && !importable.some((x) => x.e === e)) {
      plan.conflicts.push(`${where}: reference rows carry an attribute retired in the target (not imported)`);
    }
    for (const r of tDup) if (!e.duplicateRules.some((x) => x.name === r.name)) plan.notes.push(`${where}: duplicate rule "${r.name}" is only in the target (kept)`);
  }

  // After every attribute, since a level may need one added above. Saving is create-or-replace by code.
  const pEntity = (m: string, e: string) => pkg.models.find((x) => x.code === m)?.entities.find((x) => x.code === e);
  /** A non-retired attribute from the package, else the target. */
  const attrOf = (m: string, e: string, a: string) => tEntity(m, e)?.retired?.some((x) => x.code === a) ? undefined
    : pEntity(m, e)?.attributes.find((x) => x.code === a) ?? tEntity(m, e)?.attributes.find((x) => x.code === a);
  for (const m of pkg.models) {
    const tHs = tModels.get(m.code)?.hierarchies ?? [];
    for (const h of m.hierarchies ?? []) {
      const where = `${m.code}: hierarchy "${h.code}"`;
      const known = (r: EntityRef) => !!(pEntity(r.modelCode, r.entityCode) ?? tEntity(r.modelCode, r.entityCode));
      let at: EntityRef = h.leaf;
      let missing = known(at) ? null : `${at.modelCode}.${at.entityCode}`;
      for (const s of h.steps) {
        if (missing) break;
        const ref = attrOf(at.modelCode, at.entityCode, s.attributeCode)?.reference;
        if (!ref) missing = `${at.modelCode}.${at.entityCode}.${s.attributeCode}`;
        else if (!known(ref)) missing = `${ref.modelCode}.${ref.entityCode}`;
        else at = ref;
      }
      if (missing) { plan.conflicts.push(`${where} reaches ${missing}, which is neither in the package nor in the target (not saved)`); continue; }
      const th = tHs.find((x) => x.code === h.code);
      if (!th) step('saveHierarchy', { modelCode: m.code, ...hierarchyOf(h) }, `${where} is missing`);
      else if (!same(hierarchyOf(h), hierarchyOf(th))) step('saveHierarchy', { modelCode: m.code, ...hierarchyOf(h) }, `${where} differs`);
    }
    for (const th of tHs) if (!m.hierarchies?.some((x) => x.code === th.code)) plan.notes.push(`${m.code}: hierarchy "${th.code}" is only in the target (kept)`);
  }

  const pModels = new Map(pkg.models.map((m) => [m.code, m]));
  for (const t of target.catalog.models) {
    const m = pModels.get(t.code);
    if (!m) { plan.notes.push(`${t.code}: model is only in the target (kept)`); continue; }
    for (const te of t.entities) {
      const e = m.entities.find((x) => x.code === te.code);
      if (!e) { plan.notes.push(`${t.code}.${te.code}: entity is only in the target (kept)`); continue; }
      for (const ta of te.attributes) {
        if (!e.attributes.some((x) => x.code === ta.code)) plan.notes.push(`${t.code}.${te.code}.${ta.code}: attribute is only in the target (kept)`);
      }
    }
  }
  return plan;
}
