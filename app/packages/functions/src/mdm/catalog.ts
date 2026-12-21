// Loads model/entity/attribute metadata from the mdm schema.
import sql from 'mssql';
import type { AttributeDto, BusinessRuleDto, DataType, DuplicateRuleDto, EntityDto, HierarchyDto, ModelLock, ScopeAttrs } from '@rayfin-app/shared';
import type { AttributeRule } from './authz.js';
import { SYSTEM_FIELDS, type FieldDef } from '../query.js';

export interface EntityMeta extends Omit<EntityDto, 'canAdmin' | 'canWrite' | 'canSubmit' | 'canApprove'> {
  id: string;
  modelCode: string;
  /** System fields followed by attributes in display order. */
  fields: FieldDef[];
  /** Retired attributes: left out of `attributes` and `fields`, so nothing reads or writes them. */
  retiredAttributes: AttributeDto[];
  /** Business rules, enabled and disabled, by priority then name. */
  rules: BusinessRuleDto[];
  /** When a rule last changed (ISO); "validate all" compares it with its own start. */
  rulesChangedAt: string | null;
  rulesValidatedAt: string | null;
}

interface AttrRow {
  entityId: string; code: string; name: string; description: string | null; dataType: DataType;
  length: number | null; precision: number | null; scale: number | null; mandatory: boolean;
  defaultValue: string | null; displayOrder: number; displayWidth: number | null;
  refModel: string | null; refEntity: string | null; isSensitive: boolean; retiredAt: Date | null;
}

interface EntityRow {
  id: string; modelCode: string; code: string; name: string; description: string | null; isReference: boolean;
  editMode: 'direct' | 'approval'; scopeAttr1: string | null; scopeAttr2: string | null; scopeAttr3: string | null;
  owners: string | null; rulesChangedAt: Date | null; rulesValidatedAt: Date | null;
}

const ATTR_SELECT = `
  SELECT a.entityId, a.code, a.name, a.description, a.dataType, a.length, a.precision, a.scale, a.mandatory,
         a.defaultValue, a.displayOrder, a.displayWidth, a.isSensitive, a.retiredAt, rm.code AS refModel, re.code AS refEntity
  FROM mdm.Attribute a
  LEFT JOIN mdm.Entity re ON re.id = a.referenceEntityId
  LEFT JOIN mdm.Model rm ON rm.id = re.modelId`;

const ENTITY_SELECT = `
  SELECT e.id, m.code AS modelCode, e.code, e.name, e.description, e.isReference, e.editMode,
         e.scopeAttr1, e.scopeAttr2, e.scopeAttr3, e.owners, e.rulesChangedAt, e.rulesValidatedAt
  FROM mdm.Entity e JOIN mdm.Model m ON m.id = e.modelId`;

type BusinessRuleRow = Parameters<typeof rowToRule>[0] & { entityId: string };
interface RuleRow { entityId: string; id: string; name: string; fields: string }
const RULE_SELECT = 'SELECT entityId, id, name, fields FROM mdm.DuplicateRule';

/** A mdm.DuplicateRule row; `fields` is the stored JSON DuplicateRuleField[]. */
export const parseRule = (r: { id: string; name: string; fields: string }): DuplicateRuleDto =>
  ({ id: String(r.id), name: r.name, fields: JSON.parse(r.fields) as DuplicateRuleDto['fields'] });
const BUSINESS_RULE_SELECT = 'SELECT entityId, id, name, description, enabled, priority, definition, updatedBy, updatedAt FROM mdm.BusinessRule';

/** A mdm.BusinessRule row; `definition` is the stored JSON RuleDefinition. */
export const rowToRule = (r: { id: string; name: string; description: string | null; enabled: boolean; priority: number; definition: string; updatedBy: string; updatedAt: Date }): BusinessRuleDto => ({
  id: String(r.id), name: r.name, description: r.description, enabled: !!r.enabled, priority: r.priority,
  definition: JSON.parse(r.definition) as BusinessRuleDto['definition'], updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString(),
});
const HIERARCHY_SELECT = `SELECT m.code AS modelCode, h.code, h.name, h.description, h.definition, h.updatedBy, h.updatedAt
  FROM mdm.Hierarchy h JOIN mdm.Model m ON m.id = h.modelId`;

/** A mdm.Hierarchy row; `definition` is the stored JSON HierarchyDefinition. */
export const rowToHierarchy = (r: { code: string; name: string; description: string | null; definition: string; updatedBy: string; updatedAt: Date }): HierarchyDto => {
  const d = JSON.parse(r.definition) as Pick<HierarchyDto, 'leaf' | 'steps'>;
  return { code: r.code, name: r.name, description: r.description, leaf: d.leaf, steps: d.steps, updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString() };
};
const byPriority = (a: BusinessRuleDto, b: BusinessRuleDto) => a.priority - b.priority || a.name.localeCompare(b.name);
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** mdm.Model/Entity.owners: normalized emails joined with ';'. */
export const parseOwners = (s: string | null): string[] => (s ? s.split(';') : []);

export function toAttributeDto(r: AttrRow): AttributeDto {
  return {
    code: r.code, name: r.name, dataType: r.dataType, length: r.length, precision: r.precision, scale: r.scale,
    mandatory: r.mandatory, defaultValue: r.defaultValue, displayOrder: r.displayOrder, displayWidth: r.displayWidth,
    description: r.description, reference: r.refModel && r.refEntity ? { modelCode: r.refModel, entityCode: r.refEntity } : null,
    isSensitive: !!r.isSensitive, access: 'write', filterable: true, // access/filterable are per caller: getCatalog overwrites them
  };
}

export function toField(a: AttributeDto): FieldDef {
  return { code: a.code, type: a.dataType, length: a.length, precision: a.precision, scale: a.scale, mandatory: a.mandatory, reference: a.reference };
}

const byOrder = (a: AttributeDto, b: AttributeDto) => a.displayOrder - b.displayOrder || a.code.localeCompare(b.code);

function toMeta(e: EntityRow, rows: AttrRow[], rules: DuplicateRuleDto[], businessRules: BusinessRuleDto[]): EntityMeta {
  const attrs = rows.filter((r) => !r.retiredAt).map(toAttributeDto);
  const sorted = [...attrs].sort(byOrder);
  return {
    id: e.id, modelCode: e.modelCode, code: e.code, name: e.name, description: e.description, isReference: e.isReference,
    editMode: e.editMode, scopeAttrs: [e.scopeAttr1, e.scopeAttr2, e.scopeAttr3] as ScopeAttrs,
    attributes: sorted, owners: parseOwners(e.owners), fields: [...SYSTEM_FIELDS, ...sorted.map(toField)], duplicateRules: rules,
    retiredAttributes: rows.filter((r) => r.retiredAt).map(toAttributeDto).sort(byOrder),
    rules: [...businessRules].sort(byPriority), rulesChangedAt: e.rulesChangedAt ? e.rulesChangedAt.toISOString() : null,
    rulesValidatedAt: e.rulesValidatedAt ? e.rulesValidatedAt.toISOString() : null,
  };
}

/** One entity's metadata (codes matched case-insensitively by the DB collation), or null. */
export async function loadEntity(db: sql.ConnectionPool | sql.Transaction, model: string, entity: string): Promise<EntityMeta | null> {
  const rq = () => db.request();
  const e = await rq().input('m', sql.NVarChar(64), model).input('e', sql.NVarChar(64), entity)
    .query<EntityRow>(`${ENTITY_SELECT} WHERE m.code = @m AND e.code = @e`);
  const row = e.recordset[0];
  if (!row) return null;
  const a = await rq().input('id', sql.UniqueIdentifier, row.id).query<AttrRow>(`${ATTR_SELECT} WHERE a.entityId = @id`);
  const r = await rq().input('id', sql.UniqueIdentifier, row.id).query<RuleRow>(`${RULE_SELECT} WHERE entityId = @id`);
  const b = await rq().input('id', sql.UniqueIdentifier, row.id).query<BusinessRuleRow>(`${BUSINESS_RULE_SELECT} WHERE entityId = @id`);
  return toMeta(row, a.recordset, r.recordset.map(parseRule).sort(byName), b.recordset.map(rowToRule));
}

/** Explicit field-access overrides for one entity, from mdm.AttributePermission. */
export async function loadRules(db: sql.ConnectionPool | sql.Transaction, modelCode: string, entityCode: string): Promise<AttributeRule[]> {
  const r = await db.request().input('m', sql.NVarChar(64), modelCode).input('e', sql.NVarChar(64), entityCode)
    .query<AttributeRule>(`SELECT a.code AS attributeCode, p.role, p.access
      FROM mdm.AttributePermission p JOIN mdm.Attribute a ON a.id = p.attributeId
      JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId
      WHERE m.code = @m AND e.code = @e`);
  return r.recordset;
}

/** Field-access overrides of every entity of a model, keyed by lower-case entity code: one query for getCatalog. */
export async function loadRulesByEntity(db: sql.ConnectionPool | sql.Transaction, modelCode: string): Promise<Map<string, AttributeRule[]>> {
  const r = await db.request().input('m', sql.NVarChar(64), modelCode)
    .query<AttributeRule & { entityCode: string }>(`SELECT e.code AS entityCode, a.code AS attributeCode, p.role, p.access
      FROM mdm.AttributePermission p JOIN mdm.Attribute a ON a.id = p.attributeId
      JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId
      WHERE m.code = @m`);
  const out = new Map<string, AttributeRule[]>();
  for (const { entityCode, ...rule } of r.recordset) {
    const k = entityCode.toLowerCase();
    out.set(k, [...(out.get(k) ?? []), rule]);
  }
  return out;
}

export interface CatalogModel {
  code: string; name: string; description: string | null; owners: string[]; entities: EntityMeta[]; hierarchies: HierarchyDto[]; lock: ModelLock | null;
}

/** Everything; small by nature (metadata, not members). getCatalog filters by access. */
export async function loadAll(db: sql.ConnectionPool): Promise<CatalogModel[]> {
  const models = (await db.request().query<{ code: string; name: string; description: string | null; owners: string | null;
    lockedBy: string | null; lockedAt: Date | null; lockNote: string | null }>(
    'SELECT code, name, description, owners, lockedBy, lockedAt, lockNote FROM mdm.Model ORDER BY name, code')).recordset;
  const entities = (await db.request().query<EntityRow>(`${ENTITY_SELECT} ORDER BY e.name, e.code`)).recordset;
  const attrs = (await db.request().query<AttrRow>(ATTR_SELECT)).recordset;
  const byEntity = new Map<string, AttrRow[]>();
  for (const a of attrs) byEntity.set(a.entityId, [...(byEntity.get(a.entityId) ?? []), a]);
  const rules = new Map<string, DuplicateRuleDto[]>();
  for (const r of (await db.request().query<RuleRow>(RULE_SELECT)).recordset) rules.set(String(r.entityId), [...(rules.get(String(r.entityId)) ?? []), parseRule(r)]);
  const business = new Map<string, BusinessRuleDto[]>();
  for (const r of (await db.request().query<BusinessRuleRow>(BUSINESS_RULE_SELECT)).recordset) business.set(String(r.entityId), [...(business.get(String(r.entityId)) ?? []), rowToRule(r)]);
  const hierarchies = (await db.request().query<Parameters<typeof rowToHierarchy>[0] & { modelCode: string }>(`${HIERARCHY_SELECT} ORDER BY h.name, h.code`)).recordset;
  return models.map(({ lockedBy, lockedAt, lockNote, ...m }) => ({
    ...m,
    lock: lockedBy && lockedAt ? { by: lockedBy, at: lockedAt.toISOString(), note: lockNote } : null,
    hierarchies: hierarchies.filter((h) => h.modelCode === m.code).map(rowToHierarchy),
    owners: parseOwners(m.owners),
    entities: entities.filter((e) => e.modelCode === m.code).map((e) => toMeta(e, byEntity.get(e.id) ?? [], (rules.get(String(e.id)) ?? []).sort(byName), business.get(String(e.id)) ?? [])),
  }));
}
