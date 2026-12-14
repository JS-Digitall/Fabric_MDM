// E7 notification setting per model: administrators of the model switch email and Teams notifications on or off.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { MdmFunctionsSchema, NotificationSetting, Result } from '@rayfin-app/shared';
import { getPool, loadCaller, type SqlContext } from '../db.js';
import { adminReach, callerIdentity, canManage } from './authz.js';
import { fail, fe, inTx, ok } from './member-core.js';
import { refuse } from './refuse.js';
import { writeLog } from './security-log.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();

async function begin(ctx: SqlContext, modelCode: unknown) {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  if (typeof modelCode !== 'string' || !canManage(adminReach(caller), modelCode, null)) throw refuse(`Forbidden: admin on ${String(modelCode)}`);
  const m = await db.request().input('m', sql.NVarChar(64), modelCode).query('SELECT 1 AS x FROM mdm.Model WHERE code = @m');
  return { db, email: caller.email, modelCode, exists: m.recordset.length > 0 };
}

async function read(db: sql.ConnectionPool | sql.Transaction, modelCode: string): Promise<NotificationSetting> {
  const r = await db.request().input('m', sql.NVarChar(64), modelCode)
    .query<{ enabled: boolean; changedBy: string; changedAt: Date }>('SELECT enabled, changedBy, changedAt FROM mdm.NotificationSetting WHERE modelCode = @m');
  const x = r.recordset[0];
  return { modelCode, enabled: x?.enabled ?? false, changedBy: x?.changedBy ?? null, changedAt: x ? x.changedAt.toISOString() : null };
}

udf.func('getNotifications', async (input: In<'getNotifications'>, ctx: SqlContext): Promise<Result<NotificationSetting>> => {
  const c = await begin(ctx, input.modelCode);
  if (!c.exists) return fail([fe('modelCode', 'invalid', 'No such model')]);
  return ok(await read(c.db, c.modelCode));
});

udf.func('setNotifications', async (input: In<'setNotifications'>, ctx: SqlContext): Promise<Result<NotificationSetting>> => {
  const c = await begin(ctx, input.modelCode);
  if (!c.exists) return fail([fe('modelCode', 'invalid', 'No such model')]);
  if (typeof input.enabled !== 'boolean') return fail([fe('enabled', 'invalid', 'Use true or false')]);
  const enabled = input.enabled;
  return inTx(c.db, async (tx) => {
    const before = await read(tx, c.modelCode);
    await tx.request().input('m', sql.NVarChar(64), c.modelCode).input('on', sql.Bit, enabled).input('by', sql.NVarChar(254), c.email)
      .query(`MERGE mdm.NotificationSetting AS t USING (SELECT @m AS modelCode) AS s ON t.modelCode = s.modelCode
        WHEN MATCHED THEN UPDATE SET enabled = @on, changedBy = @by, changedAt = SYSUTCDATETIME()
        WHEN NOT MATCHED THEN INSERT (modelCode, enabled, changedBy) VALUES (@m, @on, @by);`);
    const after = await read(tx, c.modelCode);
    await writeLog(tx, { byEmail: c.email, action: 'notifications', modelCode: c.modelCode, entityCode: null, before, after });
    return ok(after);
  });
});
