// Derived hierarchy Functions (E10): model administrators keep a model's hierarchies; readers of every level browse them.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { FieldError, HierarchyDto, HierarchyNode, HierarchyRow, MdmFunctionsSchema, Result } from '@rayfin-app/shared';
import { getPool, loadCaller, type CallerRoles, type SqlContext } from '../db.js';
import { bindParams, ident, ParamBag, scopePredicate } from '../query.js';
import { adminReach, callerIdentity, canManage, fieldPolicy, readableIn, requireScope } from './authz.js';
import { loadAll, loadEntity, loadRules, rowToHierarchy, type CatalogModel } from './catalog.js';
import { codeError, nameError } from './catalog-functions.js';
import { buildTree, lookupIn, pageOf, readableLevels, resolveLevels, type Level, type LevelRow, type Tree } from './hierarchy.js';
import { fail, fe, inTx, ok, scopeOf, table } from './member-core.js';
import { refuse } from './refuse.js';
import { writeLog } from './security-log.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const dup = (e: unknown) => [2627, 2601].includes((e as { number?: number }).number ?? 0);

/** Model-wide administrators (the same assignment getCatalog reports as ModelDto.canAdmin), then the loaded catalog. */
async function begin(ctx: SqlContext, modelCode: unknown) {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  if (!canManage(adminReach(caller), String(modelCode), null)) throw refuse(`Forbidden: admin on ${String(modelCode)}`);
  const models = await loadAll(db);
  return { db, caller, models, model: models.find((m) => same(m.code, String(modelCode))) };
}

const noModel = (modelCode: unknown) => fail<never>([fe('modelCode', 'invalid', 'Model {modelCode} does not exist', { modelCode: String(modelCode) })]);

function inputErrors(input: In<'saveHierarchy'>, model: CatalogModel): FieldError[] {
  const e = [codeError(input.code, (c) => c.toLowerCase().startsWith('v_')), nameError(input.name)].filter((x): x is FieldError => !!x);
  if (!e.length && model.entities.some((x) => same(x.code, input.code))) e.push(fe('code', 'duplicate', 'Entity {code} already exists', { code: input.code }));
  if (input.description != null && (typeof input.description !== 'string' || input.description.length > 1000)) {
    e.push(fe('description', 'invalid', 'Description is at most 1000 characters'));
  }
  if (typeof input.leaf?.modelCode === 'string' && !same(input.leaf.modelCode, model.code)) {
    e.push(fe('leaf', 'invalid', 'The leaf entity must belong to model {modelCode}', { modelCode: model.code }));
  }
  return e;
}

udf.func('saveHierarchy', async (input: In<'saveHierarchy'>, ctx: SqlContext): Promise<Result<HierarchyDto>> => {
  const { db, caller, models, model } = await begin(ctx, input.modelCode);
  if (!model) return noModel(input.modelCode);
  const errors = inputErrors(input, model);
  if (errors.length) return fail(errors);
  const lookup = lookupIn(models);
  // An entity the caller cannot read is refused, not described: its attributes would otherwise leak through the chain errors.
  const r = resolveLevels(input, (m, e) => {
    const meta = lookup(m, e);
    if (meta) requireScope(caller, meta.modelCode, meta.code, 'read', meta.scopeAttrs);
    return meta;
  });
  if ('errors' in r) return fail(r.errors);
  const definition = { leaf: { modelCode: r.levels[0].modelCode, entityCode: r.levels[0].entityCode }, steps: input.steps.map((s) => ({ attributeCode: s.attributeCode })) };
  const before = model.hierarchies.find((h) => same(h.code, input.code)) ?? null;
  try {
    return await inTx(db, async (tx) => {
      const out = 'OUTPUT inserted.code, inserted.name, inserted.description, inserted.definition, inserted.updatedBy, inserted.updatedAt';
      const res = await tx.request().input('m', sql.NVarChar(64), model.code).input('c', sql.NVarChar(64), input.code)
        .input('n', sql.NVarChar(200), input.name.trim()).input('d', sql.NVarChar(1000), input.description ?? null)
        .input('def', sql.NVarChar(sql.MAX), JSON.stringify(definition)).input('by', sql.NVarChar(254), caller.email)
        .query(before
          ? `UPDATE h SET name = @n, description = @d, definition = @def, updatedBy = @by, updatedAt = SYSUTCDATETIME() ${out}
               FROM mdm.Hierarchy h JOIN mdm.Model m ON m.id = h.modelId WHERE m.code = @m AND h.code = @c`
          : `INSERT INTO mdm.Hierarchy (modelId, code, name, description, definition, updatedBy) ${out}
               SELECT id, @c, @n, @d, @def, @by FROM mdm.Model WHERE code = @m`);
      // Deleted meanwhile: report it as a conflict rather than recreating it silently.
      if (!res.recordset[0]) return fail<HierarchyDto>([fe('code', 'invalid', 'Hierarchy {code} changed meanwhile; try again', { code: input.code })]);
      const dto = rowToHierarchy(res.recordset[0]);
      await writeLog(tx, { byEmail: caller.email, action: 'hierarchy', modelCode: model.code, entityCode: null, before, after: dto });
      return ok(dto);
    });
  } catch (e) {
    // Created meanwhile under the same code (UQ_Hierarchy_model_code).
    if (dup(e)) return fail([fe('code', 'duplicate', 'Hierarchy {code} already exists', { code: input.code })]);
    throw e;
  }
});

udf.func('deleteHierarchy', async (input: In<'deleteHierarchy'>, ctx: SqlContext): Promise<Result<null>> => {
  const { db, caller, model } = await begin(ctx, input.modelCode);
  if (!model) return noModel(input.modelCode);
  const before = model.hierarchies.find((h) => same(h.code, String(input.code)));
  if (!before) return fail([fe('code', 'invalid', 'Hierarchy {code} does not exist', { code: String(input.code) })]);
  return inTx(db, async (tx) => {
    await tx.request().input('m', sql.NVarChar(64), model.code).input('c', sql.NVarChar(64), before.code)
      .query('DELETE h FROM mdm.Hierarchy h JOIN mdm.Model m ON m.id = h.modelId WHERE m.code = @m AND h.code = @c');
    await writeLog(tx, { byEmail: caller.email, action: 'hierarchy', modelCode: model.code, entityCode: null, before, after: null });
    return ok(null);
  });
});

const NOT_FOUND = 'Hierarchy not found';

/**
 * Each level's non-retired members as tree rows. With a caller: only rows in their read scope, and a reference they may not
 * read on that row (judged by the row's own scope, as queryMembers masks) counts as empty. `null` = publication: everything.
 */
// shortcut: the whole tree is built in memory per read; move children to SQL-side paging if the go-live load test says hierarchy reads are too slow
export async function loadTree(db: sql.ConnectionPool | sql.Transaction, levels: Level[], caller: CallerRoles | null): Promise<Tree> {
  const rows: LevelRow[][] = [];
  for (const l of levels) { // sequential: a transaction runs one request at a time
    const meta = await loadEntity(db, l.modelCode, l.entityCode);
    if (!meta) throw refuse(NOT_FOUND);
    const bag = new ParamBag();
    const where = ["[status] <> 'retired'"];
    let readable: ((r: Record<string, unknown>) => Set<string>) | null = null;
    if (caller) {
      const sp = scopePredicate(requireScope(caller, meta.modelCode, meta.code, 'read', meta.scopeAttrs), bag);
      if (sp) where.push(sp);
      const policy = fieldPolicy(caller, meta, await loadRules(db, meta.modelCode, meta.code));
      readable = (r) => readableIn(policy, scopeOf(meta, r));
    }
    const cols = [...new Set([l.up, l.self, ...meta.scopeAttrs].filter((c): c is string => c !== null))];
    const res = await bindParams(db.request(), bag.params)
      .query<Record<string, unknown>>(`SELECT [code], [name]${cols.map((c) => `, ${ident(c)}`).join('')} FROM ${table(meta)} WHERE ${where.join(' AND ')}`);
    rows.push(res.recordset.map((r) => {
      const shown = readable?.(r);
      const ref = (a: string | null) => (a !== null && (!shown || shown.has(a)) ? (r[a] as string | null) ?? null : null);
      return { code: String(r.code), name: (r.name as string | null) ?? null, up: ref(l.up), self: ref(l.self) };
    }));
  }
  return buildTree(levels, rows);
}

/** The caller's view of a hierarchy; unknown and unreadable are the same refusal. */
async function treeFor(ctx: SqlContext, modelCode: unknown, hierarchyCode: unknown): Promise<Tree> {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  const models = await loadAll(db);
  const h = models.find((m) => same(m.code, String(modelCode)))?.hierarchies.find((x) => same(x.code, String(hierarchyCode)));
  const levels = h ? readableLevels(caller, h, models) : null;
  if (!levels) throw refuse(NOT_FOUND);
  return loadTree(db, levels, caller);
}

udf.func('getHierarchyChildren', async (input: In<'getHierarchyChildren'>, ctx: SqlContext): Promise<{ nodes: HierarchyNode[]; nextCursor: string | null; hasNone: boolean }> => {
  const tree = await treeFor(ctx, input.modelCode, input.hierarchyCode);
  const p = input.parent ?? null;
  if (p !== null && p !== 'none' && (typeof p !== 'object' || typeof p.level !== 'number' || typeof p.code !== 'string')) throw refuse('Invalid parent');
  const page = pageOf(tree.children(p), input.pageSize, input.after);
  return { nodes: page.items, nextCursor: page.nextCursor, hasNone: tree.hasNone() };
});

udf.func('readHierarchy', async (input: In<'readHierarchy'>, ctx: SqlContext): Promise<{ rows: HierarchyRow[]; nextCursor: string | null }> => {
  const page = pageOf((await treeFor(ctx, input.modelCode, input.hierarchyCode)).rows(), input.pageSize, input.after);
  return { rows: page.items, nextCursor: page.nextCursor };
});
