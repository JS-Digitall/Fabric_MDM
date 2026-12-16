// Model lock (E12): model administrators freeze a model's member data, fix it, then unlock or commit it.
// Lock order: the mdm.Model row first (UPDLOCK, HOLDLOCK), as every guarded member write takes it.
// Each statement touches only this model's row (a scan under HOLDLOCK would lock every model's): FORCESEEK on the code lookup,
// then updates by the clustered key id (FORCESEEK is not allowed on an UPDATE target).
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { MdmFunctionsSchema, ModelLock, ModelVersionDto, Result } from '@rayfin-app/shared';
import { getPool, loadCaller, type SqlContext } from '../db.js';
import { adminReach, callerIdentity, canManage } from './authz.js';
import { loadAll } from './catalog.js';
import { commitErrors, type CommitFacts } from './commit.js';
import { lookupIn, readableLevels, resolveLevels, type Level } from './hierarchy.js';
import { publishHierarchyTx, sensitiveStep } from './hierarchy-functions.js';
import { fail, fe, inTx, ok, Refusal, table } from './member-core.js';
import { emit } from './outbox.js';
import { publishEntityTx } from './publication-functions.js';
import { tableHolder } from './publication.js';
import { refuse } from './refuse.js';
import { writeLog } from './security-log.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const MAX_NOTE = 500;
// mdm.Outbox.entityCode is NOT NULL; model events carry '' (documented in docs/api.md).
const MODEL_EVENT = '';

/** Model-wide administrators only; entity administrators are not model administrators. */
async function begin(ctx: SqlContext, modelCode: unknown) {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  if (!canManage(adminReach(caller), String(modelCode), null)) throw refuse(`Forbidden: admin on ${String(modelCode)}`);
  return { db, caller };
}

/** The model row, locked for the rest of the transaction; null = no such model. */
async function modelRow(tx: sql.Transaction, modelCode: string) {
  const r = await tx.request().input('m', sql.NVarChar(64), modelCode).query<{ id: string; code: string; lockedBy: string | null; lockedAt: Date | null; lockNote: string | null }>(
    'SELECT id, code, lockedBy, lockedAt, lockNote FROM mdm.Model WITH (UPDLOCK, HOLDLOCK, FORCESEEK) WHERE code = @m');
  const row = r.recordset[0];
  if (!row) return null;
  return { id: row.id, code: row.code, lock: row.lockedBy && row.lockedAt ? { by: row.lockedBy, at: row.lockedAt.toISOString(), note: row.lockNote } : null };
}

const noModel = <T>(modelCode: string) => fail<T>([fe('modelCode', 'invalid', 'Model {modelCode} does not exist', { modelCode })]);

udf.func('lockModel', async (input: In<'lockModel'>, ctx: SqlContext): Promise<Result<ModelLock>> => {
  const { db, caller } = await begin(ctx, input.modelCode);
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') return fail([fe('note', 'invalid', 'Note must be text')]);
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
  if (note && note.length > MAX_NOTE) return fail([fe('note', 'invalid', 'Note is at most {MAX_NOTE} characters', { MAX_NOTE })]);
  return inTx(db, async (tx) => {
    const model = await modelRow(tx, String(input.modelCode));
    if (!model) return noModel<ModelLock>(String(input.modelCode));
    if (model.lock) {
      return fail<ModelLock>([fe('modelCode', 'invalid', 'Model {model} is already locked by {by} since {at}', { model: model.code, ...model.lock })]);
    }
    const r = await tx.request().input('id', sql.UniqueIdentifier, model.id).input('by', sql.NVarChar(254), caller.email).input('n', sql.NVarChar(MAX_NOTE), note)
      .query<{ lockedAt: Date }>('UPDATE mdm.Model SET lockedBy = @by, lockedAt = SYSUTCDATETIME(), lockNote = @n OUTPUT inserted.lockedAt WHERE id = @id');
    const lock: ModelLock = { by: caller.email, at: r.recordset[0].lockedAt.toISOString(), note };
    await writeLog(tx, { byEmail: caller.email, action: 'lock', modelCode: model.code, entityCode: null, before: null, after: lock });
    await emit(tx, { kind: 'model.locked', modelCode: model.code, entityCode: MODEL_EVENT, actorEmail: caller.email });
    return ok(lock);
  });
});

udf.func('unlockModel', async (input: In<'unlockModel'>, ctx: SqlContext): Promise<Result<null>> => {
  const { db, caller } = await begin(ctx, input.modelCode);
  return inTx(db, async (tx) => {
    const model = await modelRow(tx, String(input.modelCode));
    if (!model) return noModel<null>(String(input.modelCode));
    if (!model.lock) return fail<null>([fe('modelCode', 'invalid', 'Model {model} is not locked', { model: model.code })]);
    await tx.request().input('id', sql.UniqueIdentifier, model.id).query('UPDATE mdm.Model SET lockedBy = NULL, lockedAt = NULL, lockNote = NULL WHERE id = @id');
    await writeLog(tx, { byEmail: caller.email, action: 'unlock', modelCode: model.code, entityCode: null, before: model.lock, after: null });
    await emit(tx, { kind: 'model.unlocked', modelCode: model.code, entityCode: MODEL_EVENT, actorEmail: caller.email });
    return ok(null);
  });
});

const MAX_LABEL = 200;
const byCode = (a: { code: string }, b: { code: string }) => a.code.localeCompare(b.code);
/** A publish refused inside the commit rolls the whole commit back. */
const done = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Refusal(r.errors);
  return r.value;
};

udf.func('commitModel', async (input: In<'commitModel'>, ctx: SqlContext): Promise<Result<ModelVersionDto>> => {
  const { db, caller } = await begin(ctx, input.modelCode);
  if (input.label !== undefined && input.label !== null && typeof input.label !== 'string') return fail([fe('label', 'invalid', 'Label must be text')]);
  const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim() : null;
  if (label && label.length > MAX_LABEL) return fail([fe('label', 'invalid', 'Label is at most {MAX_LABEL} characters', { MAX_LABEL })]);
  const models = await loadAll(db);
  const catalog = models.find((x) => x.code.toLowerCase() === String(input.modelCode).toLowerCase());
  if (!catalog) return noModel<ModelVersionDto>(String(input.modelCode));
  const lookup = lookupIn(models);
  const entities = [...catalog.entities].sort(byCode);
  const hierarchies: { modelCode: string; code: string; levels: Level[] }[] = [];
  for (const h of [...catalog.hierarchies].sort(byCode)) {
    const r = resolveLevels(h, lookup);
    if ('errors' in r) return fail(r.errors);
    // As publishHierarchy: a hierarchy crossing into a model the caller cannot read is not theirs to publish.
    if (!readableLevels(caller, h, models)) throw refuse(`Forbidden: read on every level of ${h.code}`);
    hierarchies.push({ modelCode: catalog.code, code: h.code, levels: r.levels });
  }
  return inTx(db, async (tx) => {
    const model = await modelRow(tx, catalog.code);
    if (!model) return noModel<ModelVersionDto>(catalog.code);
    const facts: CommitFacts = { locked: !!model.lock, entities: [], hierarchies: [], entityTablesHeldBy: [] };
    if (model.lock) {
      // Exclusive on the model row: administrators' writes in flight (shared lock) finish first, none start until the commit ends.
      await tx.request().input('id', sql.UniqueIdentifier, model.id).query('UPDATE mdm.Model SET lockedAt = lockedAt WHERE id = @id');
      const rules = (await tx.request().input('m', sql.NVarChar(64), model.code).query<{ code: string; hasRules: boolean; stale: boolean }>(`SELECT e.code,
        CAST(CASE WHEN EXISTS (SELECT 1 FROM mdm.BusinessRule b WHERE b.entityId = e.id AND b.enabled = 1) THEN 1 ELSE 0 END AS bit) AS hasRules,
        CAST(CASE WHEN e.rulesValidatedAt IS NULL OR e.rulesChangedAt > e.rulesValidatedAt THEN 1 ELSE 0 END AS bit) AS stale
        FROM mdm.Entity e JOIN mdm.Model m ON m.id = e.modelId WHERE m.code = @m`)).recordset;
      const counts = entities.length ? (await tx.request().query<{ i: number; members: number; warnings: number; notValidated: number }>(entities.map((e, i) =>
        `SELECT ${i} AS i, COUNT(*) AS members, ISNULL(SUM(CASE WHEN [validationStatus] = 'warnings' THEN 1 ELSE 0 END), 0) AS warnings,
         ISNULL(SUM(CASE WHEN [validationStatus] = 'notValidated' THEN 1 ELSE 0 END), 0) AS notValidated FROM ${table(e)} WHERE [status] <> 'retired'`).join(' UNION ALL '))).recordset : [];
      for (const [i, e] of entities.entries()) {
        const c = counts.find((x) => x.i === i)!;
        const r = rules.find((x) => x.code.toLowerCase() === e.code.toLowerCase());
        facts.entities.push({ code: e.code, warnings: c.warnings, notValidated: c.notValidated, members: c.members, hasRules: !!r?.hasRules, stale: !!r?.stale });
        facts.entityTablesHeldBy.push({ code: e.code, heldBy: await tableHolder(tx, model.code, e.code, 'entity') });
      }
      for (const h of hierarchies) {
        const s = sensitiveStep(h.levels, lookup);
        facts.hierarchies.push({ code: h.code, sensitive: s && `${s.entity}.${s.attribute}`, tableHeldBy: await tableHolder(tx, model.code, h.code, 'hierarchy') });
      }
    }
    const errors = commitErrors(facts);
    if (errors.length) return fail<ModelVersionDto>(errors);

    const v = (await tx.request().input('m', sql.NVarChar(64), model.code).input('l', sql.NVarChar(MAX_LABEL), label).input('by', sql.NVarChar(254), caller.email)
      .query<{ number: number; committedAt: Date }>(`INSERT INTO mdm.ModelVersion (modelCode, number, label, committedBy, committedAt)
        OUTPUT inserted.number, inserted.committedAt
        SELECT @m, ISNULL(MAX(number), 0) + 1, @l, @by, SYSUTCDATETIME() FROM mdm.ModelVersion WHERE modelCode = @m`)).recordset[0];
    const releases: ModelVersionDto['releases'] = [];
    for (const e of entities) releases.push({ kind: 'entity', code: e.code, releaseNumber: done(await publishEntityTx(tx, e, caller.email, null, v.number)).number });
    for (const h of hierarchies) releases.push({ kind: 'hierarchy', code: h.code, releaseNumber: done(await publishHierarchyTx(tx, h, caller.email, null, v.number)).number });
    await tx.request().input('m', sql.NVarChar(64), model.code).input('v', sql.Int, v.number).query(`INSERT INTO pub.ModelVersion
      (modelCode, versionNumber, label, committedBy, committedAt, kind, code, releaseNumber)
      SELECT v.modelCode, v.number, v.label, v.committedBy, v.committedAt, r.kind, r.code, r.number FROM mdm.ModelVersion v
      JOIN (SELECT 'entity' AS kind, modelCode, entityCode AS code, number, modelVersion FROM mdm.Release
        UNION ALL SELECT 'hierarchy', modelCode, hierarchyCode, number, modelVersion FROM mdm.HierarchyRelease) r ON r.modelCode = v.modelCode AND r.modelVersion = v.number
      WHERE v.modelCode = @m AND v.number = @v`);
    await tx.request().input('id', sql.UniqueIdentifier, model.id).query('UPDATE mdm.Model SET lockedBy = NULL, lockedAt = NULL, lockNote = NULL WHERE id = @id');
    const dto: ModelVersionDto = { number: v.number, label, committedBy: caller.email, committedAt: v.committedAt.toISOString(), releases };
    await writeLog(tx, { byEmail: caller.email, action: 'commit', modelCode: model.code, entityCode: null, before: model.lock, after: dto });
    await emit(tx, { kind: 'model.committed', modelCode: model.code, entityCode: MODEL_EVENT, version: v.number, actorEmail: caller.email });
    return ok(dto);
  });
});

udf.func('listModelVersions', async (input: In<'listModelVersions'>, ctx: SqlContext): Promise<ModelVersionDto[]> => {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  const m = String(input.modelCode);
  // Any role in the model (or a global one), as getCatalog shows the model.
  if (!caller.assignments.some((a) => a.modelCode === null || a.modelCode.toLowerCase() === m.toLowerCase())) throw refuse(`Forbidden: read on ${m}`);
  const r = await db.request().input('m', sql.NVarChar(64), m).query<{ number: number; label: string | null; committedBy: string; committedAt: Date;
    kind: 'entity' | 'hierarchy' | null; code: string | null; releaseNumber: number | null }>(`SELECT v.number, v.label, v.committedBy, v.committedAt, p.kind, p.code, p.releaseNumber
    FROM mdm.ModelVersion v LEFT JOIN pub.ModelVersion p ON p.modelCode = v.modelCode AND p.versionNumber = v.number
    WHERE v.modelCode = @m ORDER BY v.number DESC, p.kind, p.code`);
  const out: ModelVersionDto[] = [];
  for (const x of r.recordset) {
    if (out.at(-1)?.number !== x.number) out.push({ number: x.number, label: x.label, committedBy: x.committedBy, committedAt: x.committedAt.toISOString(), releases: [] });
    if (x.kind && x.code && x.releaseNumber !== null) out.at(-1)!.releases.push({ kind: x.kind, code: x.code, releaseNumber: x.releaseNumber });
  }
  return out;
});
