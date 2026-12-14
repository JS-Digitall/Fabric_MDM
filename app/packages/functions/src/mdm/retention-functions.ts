// Retention Functions (B-18): per-category policies and a batched run, global administrators only.
// Never deletes a member's latest version, a pending request, or a request a kept version refers to.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { MdmFunctionsSchema, Result, RetentionCategory, RetentionPolicy, RetentionRun } from '@rayfin-app/shared';
import { getPool, loadCaller, type SqlContext } from '../db.js';
import { callerIdentity, canCreateModels } from './authz.js';
import { fail, fe, inTx, ok } from './member-core.js';
import { refuse } from './refuse.js';
import { writeLog } from './security-log.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const CATEGORIES: RetentionCategory[] = ['history', 'changeRequests', 'securityLog'];
const BATCH = 5000;
/** Stop starting new batches after this, well inside the 240 s Function limit. */
const BUDGET_MS = 200_000;

async function begin(ctx: SqlContext) {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  if (!canCreateModels(caller)) throw refuse('Forbidden: only a global administrator can manage retention');
  return { db, email: caller.email };
}

interface PolicyRow { category: RetentionCategory; keepDays: number; updatedBy: string; updatedAt: Date; cutoff: Date }
const toPolicy = (r: PolicyRow): RetentionPolicy => ({ category: r.category, keepDays: r.keepDays, updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString() });
const byCategory = (a: { category: RetentionCategory }, b: { category: RetentionCategory }) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category);

async function policies(db: sql.ConnectionPool): Promise<PolicyRow[]> {
  const r = await db.request().query<PolicyRow>(`SELECT category, keepDays, updatedBy, updatedAt,
    CAST(DATEADD(day, -keepDays, SYSUTCDATETIME()) AS datetime2(3)) AS cutoff FROM mdm.RetentionPolicy`);
  return r.recordset.filter((p) => CATEGORIES.includes(p.category)).sort(byCategory);
}

const HISTORY = `FROM mdm.MemberHistory h WHERE h.changedAt < @cut AND EXISTS (SELECT 1 FROM mdm.MemberHistory n
  WHERE n.modelCode = h.modelCode AND n.entityCode = h.entityCode AND n.memberCode = h.memberCode AND n.version > h.version)`;
const REQUESTS = `FROM mdm.ChangeRequest c WHERE c.state <> 'pending' AND c.updatedAt < @cut
  AND NOT EXISTS (SELECT 1 FROM mdm.MemberHistory h WHERE h.changeRequestId = c.id)`;
const SECURITY_LOG = 'FROM mdm.SecurityLog WHERE at < @cut';

async function count(db: sql.ConnectionPool, p: PolicyRow): Promise<number> {
  const from = p.category === 'history' ? HISTORY : p.category === 'changeRequests' ? REQUESTS : SECURITY_LOG;
  const r = await db.request().input('cut', sql.DateTime2(3), p.cutoff).query<{ n: number }>(`SELECT COUNT(*) AS n ${from}`);
  return r.recordset[0].n;
}

/** Deletes one batch of the category; returns how many rows went. */
async function deleteBatch(db: sql.ConnectionPool, p: PolicyRow): Promise<number> {
  const req = db.request().input('cut', sql.DateTime2(3), p.cutoff).input('b', sql.Int, BATCH);
  if (p.category === 'history') return (await req.query(`DELETE TOP (@b) h ${HISTORY}`)).rowsAffected[0] ?? 0;
  if (p.category === 'securityLog') {
    return (await req.query<{ deleted: number }>('EXEC mdm.PurgeSecurityLog @cutoff = @cut, @batch = @b')).recordset[0].deleted;
  }
  const r = await req.query<{ n: number }>(`SET XACT_ABORT ON;
    BEGIN TRAN;
    DECLARE @ids TABLE (id uniqueidentifier PRIMARY KEY);
    INSERT INTO @ids SELECT TOP (@b) c.id ${REQUESTS};
    DELETE FROM mdm.ChangeRequestComment WHERE changeRequestId IN (SELECT id FROM @ids);
    DELETE FROM mdm.ChangeRequest WHERE id IN (SELECT id FROM @ids);
    COMMIT;
    SELECT COUNT(*) AS n FROM @ids;`);
  return r.recordset[0].n;
}

udf.func('getRetention', async (input: In<'getRetention'>, ctx: SqlContext): Promise<RetentionPolicy[]> => {
  void input;
  const { db } = await begin(ctx);
  return (await policies(db)).map(toPolicy);
});

udf.func('setRetention', async (input: In<'setRetention'>, ctx: SqlContext): Promise<Result<RetentionPolicy | null>> => {
  const { db, email } = await begin(ctx);
  const { category, keepDays } = input;
  if (!CATEGORIES.includes(category)) return fail([fe('category', 'invalid', `Category is one of ${CATEGORIES.join(', ')}`)]);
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
  const started = Date.now();
  const run: RetentionRun = { dryRun, complete: true, categories: [] };
  for (const p of await policies(db)) {
    let n = 0;
    if (dryRun) n = await count(db, p);
    else {
      for (;;) {
        if (Date.now() - started > BUDGET_MS) { run.complete = false; break; }
        const d = await deleteBatch(db, p);
        n += d;
        if (d < BATCH) break;
      }
    }
    run.categories.push({ category: p.category, keepDays: p.keepDays, cutoff: p.cutoff.toISOString(), count: n });
    if (!run.complete) break;
  }
  if (!dryRun) {
    await inTx(db, async (tx) => {
      await writeLog(tx, { byEmail: email, action: 'retention', modelCode: null, entityCode: null, before: null, after: run });
      return ok(null);
    });
  }
  return ok(run);
});
