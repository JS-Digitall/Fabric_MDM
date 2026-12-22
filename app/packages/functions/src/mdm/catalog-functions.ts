// Metadata Functions (B-01..05): models, entities, attributes, scope dimensions.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type {
  AccessGrant, AttributeDto, CatalogDto, DataType, EntityDto, EntityRef, FieldError, MdmFunctionsSchema, ModelDto, Result, ScopeAttrs,
} from '@rayfin-app/shared';
import { getPool, loadCaller, type CallerRoles, type SqlContext } from '../db.js';
import { addColumn, alterColumn, columnType, createEntityTable, ident, type FieldDef, RESERVED_ATTRIBUTE_CODES, RESERVED_SCHEMAS, schemaIdent } from '../query.js';
import { adminReach, bestAccess, canCreateModels, canManage, callerIdentity, fieldPolicy, requireScope, scopeFor, type AttributeRule } from './authz.js';
import { openRequestCount, rollbackQuietly } from './member-core.js';
import { loadAll, loadEntity, loadRules, loadRulesByEntity, parseOwners, toField, type EntityMeta } from './catalog.js';
import { writeLog } from './security-log.js';
import { rulesUsing } from './rules.js';
import { hierarchiesUsing, readableLevels } from './hierarchy.js';
import { coerce, type Coerced } from './validate.js';
import { blankPublished, hasPublishedColumn, lockReleases, publicationTableName } from './publication.js';
import { refuse } from './refuse.js';
import { fe } from './errors.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const IDENT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const NO_SCOPE: ScopeAttrs = [null, null, null];
const DATA_TYPES = new Set<DataType>(['text', 'int', 'decimal', 'date', 'bool', 'reference']);
const EMAIL = /^[^@\s]+@[^@\s]+$/;
const MAX_OWNERS = 20;

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(errors: FieldError[]): Result<T> => ({ ok: false, errors });

async function begin(ctx: SqlContext): Promise<{ db: sql.ConnectionPool; caller: CallerRoles }> {
  const db = await getPool(ctx);
  return { db, caller: await loadCaller(db, callerIdentity(ctx)) };
}

async function inTx<T>(db: sql.ConnectionPool, fn: (tx: sql.Transaction) => Promise<T>): Promise<T> {
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    const r = await fn(tx);
    await tx.commit();
    return r;
  } catch (e) {
    await rollbackQuietly(tx);
    throw e;
  }
}

export function codeError(code: unknown, reserved: (c: string) => boolean): FieldError | null {
  if (typeof code !== 'string' || !IDENT.test(code)) return fe('code', 'invalid', 'Use a letter, then letters, digits or _ (max 64)');
  if (reserved(code)) return fe('code', 'invalid', '"{code}" is reserved', { code });
  return null;
}

export function nameError(name: unknown): FieldError | null {
  return typeof name === 'string' && name.trim() && name.length <= 200 ? null : fe('name', 'required', 'Name is required (max 200 characters)');
}

/** Per-caller access hints for each attribute. */
function withAccess(meta: EntityMeta, caller: CallerRoles, rules: AttributeRule[]): AttributeDto[] {
  const policy = fieldPolicy(caller, meta, rules);
  return meta.attributes.map((a) => {
    const access = bestAccess(policy, a.code);
    // A default is a value too: don't reveal it to callers who may not see the field.
    return { ...a, defaultValue: access === 'none' ? null : a.defaultValue, access, filterable: policy.readEverywhere.has(a.code) };
  });
}

async function entityDto(db: sql.ConnectionPool, meta: EntityMeta, caller: CallerRoles, rules?: AttributeRule[]): Promise<EntityDto> {
  const { modelCode, code, scopeAttrs } = meta;
  const canAdmin = scopeFor(caller, modelCode, code, 'admin', scopeAttrs) !== null;
  return {
    code, name: meta.name, description: meta.description, isReference: meta.isReference, editMode: meta.editMode,
    scopeAttrs, duplicateRules: meta.duplicateRules,
    attributes: withAccess(meta, caller, rules ?? await loadRules(db, modelCode, code)),
    canAdmin,
    canWrite: scopeFor(caller, modelCode, code, 'write', scopeAttrs) !== null,
    canSubmit: scopeFor(caller, modelCode, code, 'submit', scopeAttrs) !== null,
    canApprove: scopeFor(caller, modelCode, code, 'approve', scopeAttrs) !== null,
    owners: meta.owners,
    ...(canAdmin ? { rulesChangedAt: meta.rulesChangedAt, rulesValidatedAt: meta.rulesValidatedAt } : {}),
    ...(canAdmin && meta.retiredAttributes.length ? { retired: meta.retiredAttributes.map((a) => ({ code: a.code, name: a.name })) } : {}),
  };
}

const isScopeAttr = (meta: EntityMeta, code: string) => meta.scopeAttrs.some((s) => s !== null && s.toLowerCase() === code.toLowerCase());

const sameModel = (a: string | null, m: string) => a !== null && a.toLowerCase() === m.toLowerCase();

udf.func('getCatalog', async (input: In<'getCatalog'>, ctx: SqlContext): Promise<CatalogDto> => {
  void input;
  const { db, caller } = await begin(ctx);
  const models: ModelDto[] = [];
  const all = await loadAll(db);
  for (const m of all) {
    const readable = m.entities.filter((e) => scopeFor(caller, m.code, e.code, 'read', e.scopeAttrs) !== null);
    const rules = readable.length ? await loadRulesByEntity(db, m.code) : new Map<string, AttributeRule[]>();
    const entities = await Promise.all(readable.map((e) => entityDto(db, e, caller, rules.get(e.code.toLowerCase()) ?? [])));
    // A model-wide assignment shows the model even before it has entities.
    const modelWide = caller.assignments.filter((a) => a.entityCode === null && (a.modelCode === null || sameModel(a.modelCode, m.code)));
    if (!entities.length && !modelWide.length) continue;
    models.push({
      code: m.code, name: m.name, description: m.description, entities,
      canAdmin: modelWide.some((a) => a.role === 'administrator'), owners: m.owners,
      hierarchies: m.hierarchies.filter((h) => readableLevels(caller, h, all) !== null), lock: m.lock,
    });
  }
  const assignments: AccessGrant[] = caller.assignments.map((a) => ({
    id: a.id!, userEmail: caller.email, role: a.role, modelCode: a.modelCode, entityCode: a.entityCode,
    scopes: [a.scope1, a.scope2, a.scope3], grantedBy: a.grantedBy ?? null, grantedAt: a.grantedAt?.toISOString() ?? null, inherited: false,
  }));
  return { caller: { email: caller.email, canCreateModels: canCreateModels(caller), assignments }, models };
}, []);

udf.func('createModel', async (input: In<'createModel'>, ctx: SqlContext): Promise<Result<ModelDto>> => {
  const { db, caller } = await begin(ctx);
  if (!canCreateModels(caller)) throw refuse('Forbidden: only a global administrator can create models');
  const errors = [codeError(input.code, (c) => RESERVED_SCHEMAS.has(c.toLowerCase())), nameError(input.name)].filter((e): e is FieldError => !!e);
  if (errors.length) return fail(errors);
  const dup = await db.request().input('c', sql.NVarChar(64), input.code).query('SELECT 1 AS x FROM mdm.Model WHERE code = @c');
  if (dup.recordset.length) return fail([fe('code', 'duplicate', 'Model {code} already exists', { code: input.code })]);
  await db.request().input('c', sql.NVarChar(64), input.code).input('n', sql.NVarChar(200), input.name.trim())
    .input('d', sql.NVarChar(2000), input.description ?? null).input('by', sql.NVarChar(254), caller.email)
    .query('INSERT INTO mdm.Model (code, name, description, createdBy) VALUES (@c, @n, @d, @by)');
  return ok({ code: input.code, name: input.name.trim(), description: input.description ?? null, entities: [], canAdmin: true, owners: [], hierarchies: [], lock: null });
}, []);

udf.func('createEntity', async (input: In<'createEntity'>, ctx: SqlContext): Promise<Result<EntityDto>> => {
  const { db, caller } = await begin(ctx);
  requireScope(caller, String(input.modelCode), String(input.code), 'admin', NO_SCOPE);
  const errors = [codeError(input.code, (c) => c.toLowerCase().startsWith('v_')), nameError(input.name)].filter((e): e is FieldError => !!e);
  if (input.scopeAttrs?.some((s) => s !== null)) errors.push(fe('scopeAttrs', 'invalid', 'Add the reference attributes first, then set scope dimensions'));
  if (errors.length) return fail(errors);
  const model = await db.request().input('m', sql.NVarChar(64), input.modelCode).query<{ id: string; code: string }>('SELECT id, code FROM mdm.Model WHERE code = @m');
  if (!model.recordset[0]) return fail([fe('modelCode', 'invalid', 'Model {modelCode} does not exist', { modelCode: input.modelCode })]);
  const { id: modelId, code: modelCode } = model.recordset[0];
  if (await loadEntity(db, modelCode, input.code)) return fail([fe('code', 'duplicate', 'Entity {code} already exists', { code: input.code })]);
  // pub.<model>_<hierarchy> must never name an entity's table.
  const h = await db.request().input('mid', sql.UniqueIdentifier, modelId).input('c', sql.NVarChar(64), input.code)
    .query('SELECT 1 AS x FROM mdm.Hierarchy WHERE modelId = @mid AND code = @c');
  if (h.recordset.length) return fail([fe('code', 'duplicate', 'Hierarchy {code} already exists', { code: input.code })]);
  await inTx(db, async (tx) => {
    await tx.request().input('mid', sql.UniqueIdentifier, modelId).input('c', sql.NVarChar(64), input.code)
      .input('n', sql.NVarChar(200), input.name.trim()).input('d', sql.NVarChar(2000), input.description ?? null)
      .input('r', sql.Bit, !!input.isReference).input('by', sql.NVarChar(254), caller.email)
      .query('INSERT INTO mdm.Entity (modelId, code, name, description, isReference, createdBy) VALUES (@mid, @c, @n, @d, @r, @by)');
    await createEntityTable(tx, modelCode, input.code);
  });
  return ok(await entityDto(db, (await loadEntity(db, modelCode, input.code))!, caller));
}, []);

/** The default coerced to the attribute's type; a reference default must name an active member of the target. */
async function checkDefault(db: sql.ConnectionPool, f: FieldDef, raw: string, target: EntityRef | null): Promise<Coerced> {
  const c = coerce(f, raw);
  if (!c.ok) return { ok: false, error: { ...c.error, field: 'defaultValue' } };
  if (target) {
    const exists = await db.request().input('c', sql.NVarChar(100), c.value)
      .query(`SELECT 1 AS x FROM ${schemaIdent(target.modelCode)}.${ident(target.entityCode)} WHERE code = @c AND status <> 'retired'`);
    if (!exists.recordset.length) return { ok: false, error: fe('defaultValue', 'reference', 'No active {code} with code {p}', { code: target.entityCode, p: String(c.value) }) };
  }
  return c;
}

function attributeErrors(a: In<'addAttribute'>['attribute'], meta: EntityMeta): FieldError[] {
  const errors: FieldError[] = [];
  const ce = codeError(a.code, (c) => RESERVED_ATTRIBUTE_CODES.has(c.toLowerCase()));
  if (ce) errors.push(ce);
  else if ([...meta.attributes, ...meta.retiredAttributes].some((x) => x.code.toLowerCase() === a.code.toLowerCase())) errors.push(fe('code', 'duplicate', 'Attribute {code} already exists', { code: a.code }));
  const ne = nameError(a.name);
  if (ne) errors.push(ne);
  if (!DATA_TYPES.has(a.dataType)) errors.push(fe('dataType', 'invalid', 'Unknown data type'));
  const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
  if (a.dataType === 'text' && a.length !== null && a.length !== undefined && !int(a.length, 1, 4000)) {
    errors.push(fe('length', 'range', 'Length must be 1–4000, or empty for unlimited'));
  }
  if (a.dataType === 'decimal') {
    const p = a.precision ?? 18, s = a.scale ?? 2;
    if (!int(p, 1, 38)) errors.push(fe('precision', 'range', 'Precision must be 1–38'));
    else if (!int(s, 0, p)) errors.push(fe('scale', 'range', 'Scale must be 0–{p}', { p }));
  }
  if (a.displayWidth !== null && a.displayWidth !== undefined && !int(a.displayWidth, 1, 2000)) errors.push(fe('displayWidth', 'range', 'Width must be 1–2000'));
  return errors;
}

udf.func('addAttribute', async (input: In<'addAttribute'>, ctx: SqlContext): Promise<Result<AttributeDto>> => {
  const { db, caller } = await begin(ctx);
  const meta = await loadEntity(db, String(input.modelCode), String(input.entityCode));
  requireScope(caller, String(input.modelCode), String(input.entityCode), 'admin', meta?.scopeAttrs ?? NO_SCOPE);
  if (!meta) return fail([fe('entityCode', 'invalid', 'Entity {modelCode}.{entityCode} does not exist', { modelCode: input.modelCode, entityCode: input.entityCode })]);
  const a = input.attribute;
  const errors = attributeErrors(a, meta);
  if (errors.length) return fail(errors);

  let target: EntityMeta | null = null;
  if (a.dataType === 'reference') {
    target = a.reference ? await loadEntity(db, a.reference.modelCode, a.reference.entityCode) : null;
    // The admin must be able to read the target, or the default check below would reveal its codes.
    if (a.reference) requireScope(caller, String(a.reference.modelCode), String(a.reference.entityCode), 'read', target?.scopeAttrs ?? NO_SCOPE);
    if (!target) return fail([fe('reference', 'reference', 'Choose an existing entity to reference')]);
  }
  const attr: AttributeDto = {
    code: a.code, name: a.name.trim(), dataType: a.dataType,
    length: a.dataType === 'text' ? a.length ?? null : null,
    precision: a.dataType === 'decimal' ? a.precision ?? 18 : null,
    scale: a.dataType === 'decimal' ? a.scale ?? 2 : null,
    mandatory: !!a.mandatory, defaultValue: a.defaultValue ?? null,
    displayOrder: a.displayOrder ?? Math.max(0, ...meta.attributes.map((x) => x.displayOrder)) + 1,
    displayWidth: a.displayWidth ?? null, description: a.description ?? null,
    reference: target ? { modelCode: target.modelCode, entityCode: target.code } : null,
    isSensitive: !!a.isSensitive, access: 'write', filterable: true,
  };
  const field = toField(attr);
  let backfill: unknown;
  if (attr.defaultValue !== null) {
    const c = await checkDefault(db, field, attr.defaultValue, attr.reference);
    if (!c.ok) return fail([c.error]);
    backfill = c.value;
  }
  const table = `${schemaIdent(meta.modelCode)}.${ident(meta.code)}`;
  const populated = (await db.request().query(`SELECT TOP (1) 1 AS x FROM ${table}`)).recordset.length > 0;
  if (attr.mandatory && populated && backfill === undefined) {
    return fail([fe('defaultValue', 'required', 'Existing members need a value: give a default for this mandatory attribute')]);
  }
  await inTx(db, async (tx) => {
    await tx.request().input('eid', sql.UniqueIdentifier, meta.id).input('c', sql.NVarChar(64), attr.code)
      .input('n', sql.NVarChar(200), attr.name).input('d', sql.NVarChar(2000), attr.description)
      .input('t', sql.NVarChar(10), attr.dataType).input('len', sql.Int, attr.length)
      .input('p', sql.Int, attr.precision).input('s', sql.Int, attr.scale).input('mand', sql.Bit, attr.mandatory)
      .input('def', sql.NVarChar(4000), attr.defaultValue).input('ord', sql.Int, attr.displayOrder)
      .input('w', sql.Int, attr.displayWidth).input('sens', sql.Bit, attr.isSensitive).input('ref', sql.UniqueIdentifier, target?.id ?? null)
      .query(`INSERT INTO mdm.Attribute (entityId, code, name, description, dataType, length, precision, scale, mandatory,
                defaultValue, displayOrder, displayWidth, referenceEntityId, isSensitive)
              VALUES (@eid, @c, @n, @d, @t, @len, @p, @s, @mand, @def, @ord, @w, @ref, @sens)`);
    // Only a mandatory attribute backfills existing members; defaults otherwise apply to new members.
    await addColumn(tx, meta.modelCode, meta.code, field, attr.mandatory ? backfill : undefined);
    if (attr.isSensitive) {
      await writeLog(tx, { byEmail: caller.email, action: 'fieldAccess', modelCode: meta.modelCode, entityCode: meta.code,
        before: { attributeCode: attr.code, isSensitive: false }, after: { attributeCode: attr.code, isSensitive: true } });
    }
  });
  return ok(withAccess({ ...meta, attributes: [...meta.attributes, attr] }, caller, await loadRules(db, meta.modelCode, meta.code)).find((x) => x.code === attr.code)!);
}, []);

/** Sizes only grow: a text length (null is unlimited), and a decimal's scale and its digits before the point. */
function sizeErrors(current: AttributeDto, next: AttributeDto, has: (k: string) => boolean): FieldError[] {
  const own = current.dataType === 'text' ? ['length'] : current.dataType === 'decimal' ? ['precision', 'scale'] : [];
  const stray = ['length', 'precision', 'scale'].filter((k) => has(k) && !own.includes(k));
  if (stray.length) return stray.map((k) => fe(k, 'invalid', 'A {dataType} attribute has no {p}', { dataType: current.dataType, p: k }));
  const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
  if (current.dataType === 'text') {
    const [was, len] = [current.length ?? null, next.length ?? null];
    if (len !== null && !int(len, 1, 4000)) return [fe('length', 'range', 'Length must be 1–4000, or empty for unlimited')];
    if (len !== null && (was === null || len < was)) return [fe('length', 'range', 'Length can only grow (now {was})', { was: was ?? 'unlimited' })];
  }
  if (current.dataType === 'decimal') {
    const [p, s, p0, s0] = [next.precision ?? 18, next.scale ?? 2, current.precision ?? 18, current.scale ?? 2];
    if (!int(p, 1, 38)) return [fe('precision', 'range', 'Precision must be 1–38')];
    if (!int(s, 0, p)) return [fe('scale', 'range', 'Scale must be 0–{p}', { p })];
    if (s < s0) return [fe('scale', 'range', 'Scale can only grow (now {s0})', { s0 })];
    if (p - s < p0 - s0) return [fe('precision', 'range', 'Digits before the decimal point can only grow (now {n})', { n: p0 - s0 })];
  }
  return [];
}

/** A published release table follows a widened column, so the next publish fits the longer values. */
async function widenPublished(tx: sql.Transaction, meta: EntityMeta, f: FieldDef): Promise<void> {
  if (!await hasPublishedColumn(tx, meta, f.code)) return;
  await tx.request().batch(`ALTER TABLE ${publicationTableName(meta.modelCode, meta.code)} ALTER COLUMN ${ident(f.code)} ${columnType(f)} NULL;`);
}

/** Every updateAttribute input except the key and `retired`: retiring or restoring takes none of them. */
const CHANGES = ['name', 'description', 'displayOrder', 'displayWidth', 'isSensitive', 'mandatory', 'length', 'precision', 'scale', 'defaultValue'] as const;

/** Retires (hides; the column becomes nullable and the attribute optional) or restores an attribute. */
async function setRetired(
  db: sql.ConnectionPool, caller: CallerRoles, meta: EntityMeta, a: AttributeDto, input: In<'updateAttribute'>,
): Promise<Result<AttributeDto>> {
  const given = input as unknown as Record<string, unknown>;
  if (typeof input.retired !== 'boolean') return fail([fe('retired', 'invalid', 'Retired must be true or false')]);
  if (CHANGES.some((k) => given[k] !== undefined)) return fail([fe('retired', 'invalid', 'Retire or restore on its own')]);
  const was = meta.retiredAttributes.includes(a);
  const next: AttributeDto = { ...a, mandatory: input.retired ? false : a.mandatory };
  const dto = () => withAccess({ ...meta, attributes: [next] }, caller, []).find((x) => x.code === a.code)!;
  if (input.retired === was) return ok(dto());
  if (input.retired) {
    if (isScopeAttr(meta, a.code)) return fail([fe('retired', 'invalid', 'A scope dimension cannot be retired')]);
    if (meta.duplicateRules.some((r) => r.fields.some((f) => f.field.toLowerCase() === a.code.toLowerCase()))) {
      return fail([fe('retired', 'invalid', 'Remove it from the duplicate rules first')]);
    }
    const used = rulesUsing(meta.rules, a.code);
    if (used.length) return fail([fe('retired', 'invalid', 'Used by business rules: {rules}. Disable or change them first', { rules: used.join(', ') })]);
    const hierarchies = hierarchiesUsing(await loadAll(db), meta.modelCode, meta.code, a.code);
    if (hierarchies.length) return fail([fe('retired', 'invalid', 'Used by hierarchies: {hierarchies}. Change or delete them first', { hierarchies: hierarchies.map((h) => h.code).join(', ') })]);
    // An open request may propose a value for it, which approval would then refuse as unknown.
    const open = await openRequestCount(db, meta.modelCode, meta.code);
    if (open > 0) return fail([fe('retired', 'invalid', '{open} change requests are still open', { open })]);
  }
  await inTx(db, async (tx) => {
    await tx.request().input('eid', sql.UniqueIdentifier, meta.id).input('c', sql.NVarChar(64), a.code).input('r', sql.Bit, input.retired)
      .query('UPDATE mdm.Attribute SET retiredAt = CASE WHEN @r = 1 THEN SYSUTCDATETIME() END, mandatory = CASE WHEN @r = 1 THEN 0 ELSE mandatory END WHERE entityId = @eid AND code = @c');
    // Members created while it is retired get no value, so the column must take NULL.
    if (input.retired && a.mandatory) await alterColumn(tx, meta.modelCode, meta.code, toField(a), false);
    await writeLog(tx, { byEmail: caller.email, action: 'attribute', modelCode: meta.modelCode, entityCode: meta.code,
      before: { attributeCode: a.code, retired: was }, after: { attributeCode: a.code, retired: input.retired } });
  });
  return ok(dto());
}

udf.func('updateAttribute', async (input: In<'updateAttribute'>, ctx: SqlContext): Promise<Result<AttributeDto>> => {
  const { db, caller } = await begin(ctx);
  const meta = await loadEntity(db, String(input.modelCode), String(input.entityCode));
  requireScope(caller, String(input.modelCode), String(input.entityCode), 'admin', meta?.scopeAttrs ?? NO_SCOPE);
  const same = (a: AttributeDto) => a.code.toLowerCase() === String(input.code).toLowerCase();
  const current = meta?.attributes.find(same);
  const retired = meta?.retiredAttributes.find(same);
  if (!meta || (!current && !retired)) return fail([fe('code', 'invalid', 'Attribute does not exist')]);
  if (input.retired !== undefined) return setRetired(db, caller, meta, (current ?? retired)!, input);
  if (!current) return fail([fe('retired', 'invalid', 'Restore the attribute first')]);
  const given = input as unknown as Record<string, unknown>;
  const has = (k: string) => given[k] !== undefined; // null is a value: no length, no default
  const next: AttributeDto = {
    ...current,
    name: input.name !== undefined ? input.name.trim() : current.name,
    description: input.description !== undefined ? input.description : current.description,
    displayOrder: input.displayOrder ?? current.displayOrder,
    displayWidth: input.displayWidth !== undefined ? input.displayWidth : current.displayWidth,
    isSensitive: input.isSensitive ?? current.isSensitive,
    mandatory: input.mandatory ?? current.mandatory,
    length: has('length') ? input.length : current.length,
    precision: input.precision ?? current.precision,
    scale: input.scale ?? current.scale,
    defaultValue: has('defaultValue') ? input.defaultValue! : current.defaultValue,
  };
  const errors = [nameError(next.name)].filter((e): e is FieldError => !!e);
  if (!Number.isInteger(next.displayOrder) || next.displayOrder < 0) errors.push(fe('displayOrder', 'range', 'Order must be a whole number ≥ 0'));
  if (next.displayWidth !== null && !(Number.isInteger(next.displayWidth) && next.displayWidth >= 1 && next.displayWidth <= 2000)) errors.push(fe('displayWidth', 'range', 'Width must be 1–2000'));
  if (typeof next.isSensitive !== 'boolean') errors.push(fe('isSensitive', 'invalid', 'Sensitive must be true or false'));
  // A hidden scope value would still leak through scope errors, so scope dimensions stay readable.
  else if (next.isSensitive && isScopeAttr(meta, current.code)) errors.push(fe('isSensitive', 'invalid', 'A scope dimension cannot be sensitive'));
  if (typeof next.mandatory !== 'boolean') errors.push(fe('mandatory', 'invalid', 'Mandatory must be true or false'));
  if (next.defaultValue !== null && typeof next.defaultValue !== 'string') errors.push(fe('defaultValue', 'invalid', 'The default must be text'));
  errors.push(...sizeErrors(current, next, has));
  if (errors.length) return fail(errors);
  const field = toField(next);
  if (has('defaultValue') && next.defaultValue !== null) {
    const c = await checkDefault(db, field, next.defaultValue, next.reference);
    if (!c.ok) return fail([c.error]);
  }
  const table = `${schemaIdent(meta.modelCode)}.${ident(meta.code)}`;
  const LOGGED = ['mandatory', 'length', 'precision', 'scale', 'defaultValue'] as const;
  const changed = LOGGED.filter((k) => (next[k] ?? null) !== (current[k] ?? null));
  const resized = changed.some((k) => k === 'length' || k === 'precision' || k === 'scale');
  const turnsSensitive = next.isSensitive && !current.isSensitive;
  // Both read before the transaction: under the release lock they could deadlock with a commit, which holds its model row and waits for that lock.
  const models = turnsSensitive ? await loadAll(db) : [];
  const rules = await loadRules(db, meta.modelCode, meta.code);
  return inTx(db, async (tx) => {
    // Before the attribute row: a publish locks releases first and reads attributes second, so the other order could deadlock. A resize reads releases too.
    if (turnsSensitive || resized) await lockReleases(tx);
    if (turnsSensitive) {
      // A hierarchy saved and published since `models` was read would keep its parents.
      const saved = (await tx.request().query<{ updatedAt: Date }>('SELECT updatedAt FROM mdm.Hierarchy')).recordset.map((h) => h.updatedAt.toISOString());
      if (saved.sort().join() !== models.flatMap((m) => m.hierarchies.map((h) => h.updatedAt)).sort().join()) {
        return fail<AttributeDto>([fe(null, 'conflict', 'Someone else changed a hierarchy; try again')]);
      }
    }
    // The checks above ran on an unlocked read: lock the row and refuse if someone changed it since.
    const locked = await tx.request().input('eid', sql.UniqueIdentifier, meta.id).input('c', sql.NVarChar(64), current.code)
      .query<{ mandatory: boolean; length: number | null; precision: number | null; scale: number | null; defaultValue: string | null; isSensitive: boolean; retiredAt: Date | null }>(
        `SELECT mandatory, length, precision, scale, defaultValue, isSensitive, retiredAt FROM mdm.Attribute WITH (UPDLOCK, HOLDLOCK)
         WHERE entityId = @eid AND code = @c`);
    const now = locked.recordset[0];
    if (!now || now.retiredAt !== null || now.isSensitive !== current.isSensitive
      || LOGGED.some((k) => (now[k] ?? null) !== (current[k] ?? null))) {
      return fail<AttributeDto>([fe(null, 'conflict', 'Someone else changed this attribute; reload and try again')]);
    }
    if (next.mandatory && !current.mandatory) {
      // The table lock keeps a member without a value from appearing between the count and the switch.
      const r = await tx.request().query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WITH (TABLOCKX, HOLDLOCK)
        WHERE ${ident(current.code)} IS NULL AND [status] <> 'retired'`);
      if (r.recordset[0].n > 0) return fail<AttributeDto>([fe('mandatory', 'required', '{n} members have no value', { n: r.recordset[0].n })]);
    }
    const col = await tx.request().input('t', sql.NVarChar(300), table).input('c', sql.NVarChar(64), current.code)
      .query<{ nullable: boolean }>('SELECT is_nullable AS nullable FROM sys.columns WHERE object_id = OBJECT_ID(@t) AND name = @c');
    const notNull = !col.recordset[0].nullable;
    // Mandatory is enforced by the Functions; a column created NOT NULL loosens when the attribute becomes optional.
    if (resized || (notNull && !next.mandatory)) await alterColumn(tx, meta.modelCode, meta.code, field, notNull && next.mandatory);
    if (resized) await widenPublished(tx, meta, field);
    await tx.request().input('eid', sql.UniqueIdentifier, meta.id).input('c', sql.NVarChar(64), current.code)
      .input('n', sql.NVarChar(200), next.name).input('d', sql.NVarChar(2000), next.description)
      .input('o', sql.Int, next.displayOrder).input('w', sql.Int, next.displayWidth).input('sens', sql.Bit, next.isSensitive)
      .input('mand', sql.Bit, next.mandatory).input('len', sql.Int, next.length ?? null).input('p', sql.Int, next.precision ?? null)
      .input('s', sql.Int, next.scale ?? null).input('def', sql.NVarChar(4000), next.defaultValue)
      .query(`UPDATE mdm.Attribute SET name = @n, description = @d, displayOrder = @o, displayWidth = @w, isSensitive = @sens,
                mandatory = @mand, length = @len, precision = @p, scale = @s, defaultValue = @def WHERE entityId = @eid AND code = @c`);
    if (next.isSensitive !== current.isSensitive) {
      const releasesBlanked = turnsSensitive && await blankPublished(tx, meta, field, hierarchiesUsing(models, meta.modelCode, meta.code, current.code));
      await writeLog(tx, { byEmail: caller.email, action: 'fieldAccess', modelCode: meta.modelCode, entityCode: meta.code,
        before: { attributeCode: current.code, isSensitive: current.isSensitive }, after: { attributeCode: current.code, isSensitive: next.isSensitive, ...(releasesBlanked ? { releasesBlanked } : {}) } });
    }
    if (changed.length) {
      const pick = (a: AttributeDto) => ({ attributeCode: current.code, ...Object.fromEntries(changed.map((k) => [k, a[k] ?? null])) });
      await writeLog(tx, { byEmail: caller.email, action: 'attribute', modelCode: meta.modelCode, entityCode: meta.code, before: pick(current), after: pick(next) });
    }
    return ok(withAccess({ ...meta, attributes: meta.attributes.map((x) => (x === current ? next : x)) }, caller, rules)
      .find((x) => x.code === next.code)!);
  });
}, []);

udf.func('setScopeAttrs', async (input: In<'setScopeAttrs'>, ctx: SqlContext): Promise<Result<EntityDto>> => {
  const { db, caller } = await begin(ctx);
  const meta = await loadEntity(db, String(input.modelCode), String(input.entityCode));
  requireScope(caller, String(input.modelCode), String(input.entityCode), 'admin', meta?.scopeAttrs ?? NO_SCOPE);
  if (!meta) return fail([fe('entityCode', 'invalid', 'Entity does not exist')]);
  const wanted = Array.isArray(input.scopeAttrs) && input.scopeAttrs.length === 3 ? input.scopeAttrs : null;
  const resolved = wanted?.map((c) => (c === null ? null : meta.attributes.find((a) => a.dataType === 'reference' && a.code.toLowerCase() === String(c).toLowerCase()) ?? undefined));
  if (!resolved || resolved.some((a) => a === undefined)) {
    return fail([fe('scopeAttrs', 'invalid', 'Each scope dimension must be a reference attribute of this entity')]);
  }
  if (resolved.some((a) => a?.isSensitive)) return fail([fe('scopeAttrs', 'invalid', 'A sensitive attribute cannot be a scope dimension')]);
  const codes = resolved.map((a) => a?.code ?? null) as ScopeAttrs;
  const open = await openRequestCount(db, meta.modelCode, meta.code);
  if (open > 0) return fail([fe('scopeAttrs', 'invalid', '{open} change requests are still open', { open })]);
  const table = `${schemaIdent(meta.modelCode)}.${ident(meta.code)}`;
  await inTx(db, async (tx) => {
    // OUTPUT deleted: "before" stays right when two administrators act at once.
    const old = await tx.request().input('id', sql.UniqueIdentifier, meta.id)
      .input('s1', sql.NVarChar(64), codes[0]).input('s2', sql.NVarChar(64), codes[1]).input('s3', sql.NVarChar(64), codes[2])
      .query<{ s1: string | null; s2: string | null; s3: string | null }>(`UPDATE mdm.Entity SET scopeAttr1 = @s1, scopeAttr2 = @s2, scopeAttr3 = @s3
        OUTPUT deleted.scopeAttr1 AS s1, deleted.scopeAttr2 AS s2, deleted.scopeAttr3 AS s3 WHERE id = @id`);
    const set = codes.map((c, i) => `[scope${i + 1}] = ${c === null ? 'NULL' : ident(c)}`).join(', ');
    await tx.request().query(`UPDATE ${table} SET ${set}`);
    const row = old.recordset[0];
    const before = [row.s1, row.s2, row.s3];
    if (before.some((c, i) => c !== codes[i])) {
      await writeLog(tx, { byEmail: caller.email, action: 'entity', modelCode: meta.modelCode, entityCode: meta.code,
        before: { scopeAttrs: before }, after: { scopeAttrs: codes } });
    }
  });
  return ok(await entityDto(db, (await loadEntity(db, meta.modelCode, meta.code))!, caller));
}, []);

udf.func('setEditMode', async (input: In<'setEditMode'>, ctx: SqlContext): Promise<Result<EntityDto>> => {
  const { db, caller } = await begin(ctx);
  const meta = await loadEntity(db, String(input.modelCode), String(input.entityCode));
  requireScope(caller, String(input.modelCode), String(input.entityCode), 'admin', meta?.scopeAttrs ?? NO_SCOPE);
  if (!meta) return fail([fe('entityCode', 'invalid', 'Entity does not exist')]);
  if (input.editMode !== 'direct' && input.editMode !== 'approval') return fail([fe('editMode', 'invalid', 'Edit mode must be direct or approval')]);
  if (input.editMode === 'direct' && meta.editMode !== 'direct') {
    const open = await openRequestCount(db, meta.modelCode, meta.code);
    if (open > 0) return fail([fe('editMode', 'invalid', '{open} change requests are still open', { open })]);
  }
  await inTx(db, async (tx) => {
    const old = await tx.request().input('id', sql.UniqueIdentifier, meta.id).input('v', sql.NVarChar(10), input.editMode)
      .query<{ editMode: string }>('UPDATE mdm.Entity SET editMode = @v OUTPUT deleted.editMode WHERE id = @id');
    const before = old.recordset[0].editMode;
    if (before !== input.editMode) {
      await writeLog(tx, { byEmail: caller.email, action: 'entity', modelCode: meta.modelCode, entityCode: meta.code,
        before: { editMode: before }, after: { editMode: input.editMode } });
    }
  });
  return ok(await entityDto(db, (await loadEntity(db, meta.modelCode, meta.code))!, caller));
}, []);

udf.func('setOwners', async (input: In<'setOwners'>, ctx: SqlContext): Promise<Result<string[]>> => {
  const { db, caller } = await begin(ctx);
  if (input.entityCode === undefined) return fail([fe('entityCode', 'required', 'Give an entity code, or null for the model')]);
  const entityCode = input.entityCode === null ? null : String(input.entityCode);
  if (!canManage(adminReach(caller), String(input.modelCode), entityCode)) {
    throw refuse(`Forbidden: admin on ${input.modelCode}${entityCode === null ? '' : `.${entityCode}`}`);
  }
  const raw: unknown[] = Array.isArray(input.owners) ? input.owners : [null];
  const emails = raw.map((x) => (typeof x === 'string' ? x.trim().toLowerCase() : ''));
  const owners = [...new Set(emails)];
  if (emails.some((x) => !EMAIL.test(x) || x.length > 254)) return fail([fe('owners', 'invalid', 'Each owner must be an email address')]);
  if (owners.length > MAX_OWNERS) return fail([fe('owners', 'invalid', 'At most {MAX_OWNERS} owners', { MAX_OWNERS })]);
  if (owners.join(';').length > 1000) return fail([fe('owners', 'tooLong', 'At most 1000 characters in all')]);
  const target = entityCode === null
    ? 'FROM mdm.Model m WHERE m.code = @m'
    : 'FROM mdm.Entity t JOIN mdm.Model m ON m.id = t.modelId WHERE m.code = @m AND t.code = @e';
  const col = entityCode === null ? 'm' : 't';
  return inTx(db, async (tx) => {
    const cur = await tx.request().input('m', sql.NVarChar(64), input.modelCode).input('e', sql.NVarChar(64), entityCode)
      .query<{ modelCode: string; entityCode: string | null; owners: string | null }>(
        `SELECT m.code AS modelCode, ${entityCode === null ? 'NULL' : 't.code'} AS entityCode, ${col}.owners ${target}`);
    const row = cur.recordset[0];
    if (!row) return fail<string[]>([fe(entityCode === null ? 'modelCode' : 'entityCode', 'invalid', 'Does not exist')]);
    await tx.request().input('m', sql.NVarChar(64), input.modelCode).input('e', sql.NVarChar(64), entityCode)
      .input('o', sql.NVarChar(1000), owners.length ? owners.join(';') : null)
      .query(`UPDATE ${col} SET owners = @o ${target}`);
    await writeLog(tx, { byEmail: caller.email, action: 'owners', modelCode: row.modelCode, entityCode: row.entityCode,
      before: parseOwners(row.owners), after: owners });
    return ok(owners);
  });
}, []);
