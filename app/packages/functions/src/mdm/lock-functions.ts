// Model lock (E12): model administrators freeze a model's member data, fix it, then unlock or commit it.
// Lock order: the mdm.Model row first (UPDLOCK, HOLDLOCK), as every guarded member write takes it.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { MdmFunctionsSchema, ModelLock, Result } from '@rayfin-app/shared';
import { getPool, loadCaller, type SqlContext } from '../db.js';
import { adminReach, callerIdentity, canManage } from './authz.js';
import { fail, fe, inTx, ok } from './member-core.js';
import { emit } from './outbox.js';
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
  const r = await tx.request().input('m', sql.NVarChar(64), modelCode).query<{ code: string; lockedBy: string | null; lockedAt: Date | null; lockNote: string | null }>(
    'SELECT code, lockedBy, lockedAt, lockNote FROM mdm.Model WITH (UPDLOCK, HOLDLOCK) WHERE code = @m');
  const row = r.recordset[0];
  if (!row) return null;
  return { code: row.code, lock: row.lockedBy && row.lockedAt ? { by: row.lockedBy, at: row.lockedAt.toISOString(), note: row.lockNote } : null };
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
    const r = await tx.request().input('m', sql.NVarChar(64), model.code).input('by', sql.NVarChar(254), caller.email).input('n', sql.NVarChar(MAX_NOTE), note)
      .query<{ lockedAt: Date }>('UPDATE mdm.Model SET lockedBy = @by, lockedAt = SYSUTCDATETIME(), lockNote = @n OUTPUT inserted.lockedAt WHERE code = @m');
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
    await tx.request().input('m', sql.NVarChar(64), model.code).query('UPDATE mdm.Model SET lockedBy = NULL, lockedAt = NULL, lockNote = NULL WHERE code = @m');
    await writeLog(tx, { byEmail: caller.email, action: 'unlock', modelCode: model.code, entityCode: null, before: model.lock, after: null });
    await emit(tx, { kind: 'model.unlocked', modelCode: model.code, entityCode: MODEL_EVENT, actorEmail: caller.email });
    return ok(null);
  });
});
