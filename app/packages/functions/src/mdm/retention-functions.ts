// Retention Functions (B-18): per-category policies and a batched run, global administrators only. The rules live in retention.ts.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { MdmFunctionsSchema, Result, RetentionPolicy, RetentionRun } from '@rayfin-app/shared';
import { getPool, loadCaller, type SqlContext } from '../db.js';
import { callerIdentity, canCreateModels } from './authz.js';
import { fail, fe, inTx, ok } from './member-core.js';
import { refuse } from './refuse.js';
import { BUDGET_MS, CATEGORIES, policies, runRetention, type PolicyRow } from './retention.js';
import { writeLog } from './security-log.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
async function begin(ctx: SqlContext) {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  if (!canCreateModels(caller)) throw refuse('Forbidden: only a global administrator can manage retention');
  return { db, email: caller.email };
}

const toPolicy = (r: PolicyRow): RetentionPolicy => ({ category: r.category, keepDays: r.keepDays, updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString() });

udf.func('getRetention', async (input: In<'getRetention'>, ctx: SqlContext): Promise<RetentionPolicy[]> => {
  void input;
  const { db } = await begin(ctx);
  return (await policies(db)).map(toPolicy);
});

udf.func('setRetention', async (input: In<'setRetention'>, ctx: SqlContext): Promise<Result<RetentionPolicy | null>> => {
  const { db, email } = await begin(ctx);
  const { category, keepDays } = input;
  if (!CATEGORIES.includes(category)) return fail([fe('category', 'invalid', 'Category is one of {p}', { p: CATEGORIES.join(', ') })]);
  if (keepDays !== null && !(Number.isInteger(keepDays) && keepDays >= 30 && keepDays <= 36500)) {
    return fail([fe('keepDays', 'invalid', 'Keep at least 30 and at most 36500 days, or nothing to keep forever')]);
  }
  return inTx(db, async (tx) => {
    const before = (await tx.request().input('c', sql.NVarChar(20), category)
      .query<{ keepDays: number }>('SELECT keepDays FROM mdm.RetentionPolicy WITH (UPDLOCK, HOLDLOCK) WHERE category = @c')).recordset[0];
    let after: RetentionPolicy | null = null;
    if (keepDays === null) {
      await tx.request().input('c', sql.NVarChar(20), category).query('DELETE FROM mdm.RetentionPolicy WHERE category = @c');
    } else {
      const r = await tx.request().input('c', sql.NVarChar(20), category).input('k', sql.Int, keepDays).input('by', sql.NVarChar(254), email)
        .query<PolicyRow>(`MERGE mdm.RetentionPolicy AS t USING (SELECT @c AS category) AS s ON t.category = s.category
          WHEN MATCHED THEN UPDATE SET keepDays = @k, updatedBy = @by, updatedAt = SYSUTCDATETIME()
          WHEN NOT MATCHED THEN INSERT (category, keepDays, updatedBy) VALUES (@c, @k, @by)
          OUTPUT inserted.category, inserted.keepDays, inserted.updatedBy, inserted.updatedAt;`);
      after = toPolicy(r.recordset[0]);
    }
    if (before || after) {
      await writeLog(tx, {
        byEmail: email, action: 'retention', modelCode: null, entityCode: null,
        before: before ? { category, keepDays: before.keepDays } : null, after: after ? { category, keepDays } : null,
      });
    }
    return ok(after);
  });
});

udf.func('applyRetention', async (input: In<'applyRetention'>, ctx: SqlContext): Promise<Result<RetentionRun>> => {
  const { db, email } = await begin(ctx);
  const dryRun = input.dryRun !== false;
  const run = await runRetention(db, dryRun, Date.now() + BUDGET_MS);
  if (!dryRun) {
    await inTx(db, async (tx) => {
      await writeLog(tx, { byEmail: email, action: 'retention', modelCode: null, entityCode: null, before: null, after: run });
      return ok(null);
    });
  }
  return ok(run);
});
