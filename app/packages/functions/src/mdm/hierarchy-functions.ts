// Derived hierarchy Functions (E10): model administrators keep a model's hierarchies; readers of every level browse them.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { FieldError, HierarchyDto, HierarchyNode, HierarchyReleaseDto, HierarchyRow, MdmFunctionsSchema, Result } from '@rayfin-app/shared';
import { getPool, loadCaller, type CallerRoles, type SqlContext } from '../db.js';
import { bindParams, ident, ParamBag, scopePredicate } from '../query.js';
import { adminReach, callerIdentity, canManage, fieldPolicy, readableIn, requireScope } from './authz.js';
import { loadAll, loadEntity, loadRules, rowToHierarchy, type CatalogModel } from './catalog.js';
import { codeError, nameError } from './catalog-functions.js';
import { buildTree, lookupIn, pageOf, readableLevels, resolveLevels, type Level, type LevelRow, type Tree } from './hierarchy.js';
import { fail, fe, inTx, ok, scopeOf, table } from './member-core.js';
import { emit } from './outbox.js';
import { publicationTableName, sensitiveNow, tableHolder } from './publication.js';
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
 * Each level's members as tree rows. With a caller (browsing): non-retired rows in their read scope, and a reference they may not
 * read on that row (judged by the row's own scope, as queryMembers masks) counts as empty; a hidden recursive one is flagged
 * `selfHidden`, so the member goes under (none) rather than on top. `null` = publication: every active row.
 */
// shortcut: the whole tree is built in memory per read; move children to SQL-side paging if the go-live load test says hierarchy reads are too slow
export async function loadTree(db: sql.ConnectionPool | sql.Transaction, levels: Level[], caller: CallerRoles | null): Promise<Tree> {
  const rows: LevelRow[][] = [];
  for (const l of levels) { // sequential: a transaction runs one request at a time
    const meta = await loadEntity(db, l.modelCode, l.entityCode);
    if (!meta) throw refuse(NOT_FOUND);
    const bag = new ParamBag();
    const where = [caller ? "[status] <> 'retired'" : "[status] = 'active'"];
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
      return { code: String(r.code), name: (r.name as string | null) ?? null, up: ref(l.up), self: ref(l.self), selfHidden: l.self !== null && !!shown && !shown.has(l.self) };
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

const MAX_NOTE = 500;
const COLS = '[level], [modelCode], [entityCode], [code], [name], [parentLevel], [parentCode]';
interface ReleaseRow { number: number; publishedBy: string; publishedAt: Date; nodeCount: number; note: string | null; modelVersion: number | null }
const toRelease = (r: ReleaseRow, modelCode: string, hierarchyCode: string): HierarchyReleaseDto => ({
  modelCode, hierarchyCode, number: r.number, publishedBy: r.publishedBy, publishedAt: r.publishedAt.toISOString(), nodeCount: r.nodeCount, note: r.note, modelVersion: r.modelVersion,
});

udf.func('publishHierarchy', async (input: In<'publishHierarchy'>, ctx: SqlContext): Promise<Result<HierarchyReleaseDto>> => {
  const { db, caller, models, model } = await begin(ctx, input.modelCode);
  if (!model) return noModel(input.modelCode);
  const h = model.hierarchies.find((x) => same(x.code, String(input.hierarchyCode)));
  if (!h) return fail([fe('hierarchyCode', 'invalid', 'Hierarchy {hierarchyCode} does not exist', { hierarchyCode: String(input.hierarchyCode) })]);
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') return fail([fe('note', 'invalid', 'Note must be text')]);
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
  if (note && note.length > MAX_NOTE) return fail([fe('note', 'invalid', 'Note is at most {MAX_NOTE} characters', { MAX_NOTE })]);
  const lookup = lookupIn(models);
  const r = resolveLevels(h, lookup);
  if ('errors' in r) return fail(r.errors);
  // As save: the publisher must read every level's entity, or a hierarchy crossing models would publish members they cannot read.
  if (!readableLevels(caller, h, models)) throw refuse(`Forbidden: read on every level of ${h.code}`);
  return inTx(db, (tx) => publishHierarchyTx(tx, { modelCode: model.code, code: h.code, levels: r.levels }, caller.email, note, null));
});

/** Publication leaves sensitive attributes out; parent codes would reveal them. The first sensitive step attribute, or null. */
export function sensitiveStep(levels: Level[], lookup: ReturnType<typeof lookupIn>): { entity: string; attribute: string } | null {
  for (const l of levels) {
    const meta = lookup(l.modelCode, l.entityCode)!;
    const a = meta.attributes.find((x) => x.isSensitive && [l.up, l.self].some((s) => s !== null && same(s, x.code)));
    if (a) return { entity: meta.code, attribute: a.code };
  }
  return null;
}

/** Appends the next release of a hierarchy inside the caller's transaction; `modelVersion` is set by a model commit (E12). */
export async function publishHierarchyTx(
  tx: sql.Transaction, h: { modelCode: string; code: string; levels: Level[] }, by: string, note: string | null, modelVersion: number | null,
): Promise<Result<HierarchyReleaseDto>> {
  const target = publicationTableName(h.modelCode, h.code);
  const rq = () => tx.request().input('m', sql.NVarChar(64), h.modelCode).input('h', sql.NVarChar(64), h.code);
  // Clash scan first: it locks mdm.Release before mdm.HierarchyRelease, the order publishEntity takes them in, so the two cannot deadlock.
  const holder = await tableHolder(tx, h.modelCode, h.code, 'hierarchy');
  if (holder) {
    return fail<HierarchyReleaseDto>([fe('hierarchyCode', 'conflict', 'Table pub.{model}_{hierarchy} already holds releases of {holder}', { model: h.modelCode, hierarchy: h.code, holder })]);
  }
  // Serialises publishes of one hierarchy: the range lock covers "no release yet" too.
  const head = await rq().query<{ n: number; at: Date }>(`SELECT ISNULL(MAX(number), 0) + 1 AS n, CAST(SYSUTCDATETIME() AS datetime2(3)) AS at
    FROM mdm.HierarchyRelease WITH (UPDLOCK, HOLDLOCK) WHERE modelCode = @m AND hierarchyCode = @h`);
  const { n: number, at } = head.recordset[0];
  for (const l of h.levels) {
    const sensitive = await sensitiveNow(tx, l.modelCode, l.entityCode);
    const attribute = [l.up, l.self].find((a) => a !== null && sensitive.has(a.toLowerCase()));
    if (attribute) {
      return fail<HierarchyReleaseDto>([fe('hierarchyCode', 'invalid', 'Attribute {entity}.{attribute} is sensitive, so hierarchy {hierarchyCode} cannot be published',
        { entity: l.entityCode, attribute, hierarchyCode: h.code })]);
    }
  }
  const nodes = (await loadTree(tx, h.levels, null)).rows();
  await tx.request().input('t', sql.NVarChar(300), target).query(`IF OBJECT_ID(@t) IS NULL CREATE TABLE ${target} (
    [releaseNumber] int NOT NULL, [publishedAt] datetime2(3) NOT NULL, [level] int NOT NULL, [modelCode] nvarchar(64) NOT NULL,
    [entityCode] nvarchar(64) NOT NULL, [code] nvarchar(100) NOT NULL, [name] nvarchar(200) NULL, [parentLevel] int NULL, [parentCode] nvarchar(100) NULL,
    PRIMARY KEY ([releaseNumber], [level], [code]))`);
  await tx.request().input('n', sql.Int, number).input('at', sql.DateTime2(3), at).input('j', sql.NVarChar(sql.MAX), JSON.stringify(nodes))
    .query(`INSERT INTO ${target} ([releaseNumber], [publishedAt], ${COLS})
      SELECT @n, @at, ${COLS} FROM OPENJSON(@j) WITH ([level] int, [modelCode] nvarchar(64), [entityCode] nvarchar(64), [code] nvarchar(100),
        [name] nvarchar(200), [parentLevel] int, [parentCode] nvarchar(100))`);
  const row: ReleaseRow = { number, publishedBy: by, publishedAt: at, nodeCount: nodes.length, note, modelVersion };
  await rq().input('n', sql.Int, number).input('by', sql.NVarChar(254), by).input('at', sql.DateTime2(3), at)
    .input('cnt', sql.Int, row.nodeCount).input('note', sql.NVarChar(MAX_NOTE), note).input('v', sql.Int, modelVersion)
    .query('INSERT INTO mdm.HierarchyRelease (modelCode, hierarchyCode, number, publishedBy, publishedAt, nodeCount, note, modelVersion) VALUES (@m, @h, @n, @by, @at, @cnt, @note, @v)');
  await emit(tx, { kind: 'hierarchy.published', modelCode: h.modelCode, entityCode: h.levels[0].entityCode, memberCode: h.code, version: number, actorEmail: by });
  return ok(toRelease(row, h.modelCode, h.code));
}

udf.func('listHierarchyReleases', async (input: In<'listHierarchyReleases'>, ctx: SqlContext): Promise<HierarchyReleaseDto[]> => {
  const { db, model } = await begin(ctx, input.modelCode);
  const h = model?.hierarchies.find((x) => same(x.code, String(input.hierarchyCode)));
  if (!model || !h) throw refuse(NOT_FOUND);
  const r = await db.request().input('m', sql.NVarChar(64), model.code).input('h', sql.NVarChar(64), h.code)
    .query<ReleaseRow>(`SELECT number, publishedBy, publishedAt, nodeCount, note, modelVersion FROM mdm.HierarchyRelease
      WHERE modelCode = @m AND hierarchyCode = @h ORDER BY number DESC`);
  return r.recordset.map((x) => toRelease(x, model.code, h.code));
});
