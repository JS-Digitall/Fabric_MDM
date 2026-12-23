// Retention (B-18, E5): per-category policies applied in batches until a deadline. Shared by applyRetention and the retention job.
// Never deletes a member's latest version, a pending request, a request a kept version refers to, an entity's or hierarchy's
// latest release, a release of a model version, or an outbox event that is not done.
import sql from 'mssql';
import type { RetentionCategory, RetentionRun } from '@rayfin-app/shared';
import { publicationTableName } from './publication.js';

export const CATEGORIES: RetentionCategory[] = ['history', 'changeRequests', 'securityLog', 'releases', 'outbox', 'attachments'];
const BATCH = 5000;
const FILE_BATCH = 50;
/** Stop starting new batches after this. A batch that waits for a publish can run past the 240 s Function limit; the next run continues. */
export const BUDGET_MS = 200_000;

export interface PolicyRow { category: RetentionCategory; keepDays: number; updatedBy: string; updatedAt: Date; cutoff: Date }
const byCategory = (a: { category: RetentionCategory }, b: { category: RetentionCategory }) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category);

export async function policies(db: sql.ConnectionPool): Promise<PolicyRow[]> {
  const r = await db.request().query<PolicyRow>(`SELECT category, keepDays, updatedBy, updatedAt,
    CAST(DATEADD(day, -keepDays, SYSUTCDATETIME()) AS datetime2(3)) AS cutoff FROM mdm.RetentionPolicy`);
  return r.recordset.filter((p) => CATEGORIES.includes(p.category)).sort(byCategory);
}

const FROM: Record<RetentionCategory, string> = {
  history: `FROM mdm.MemberHistory h WHERE h.changedAt < @cut AND EXISTS (SELECT 1 FROM mdm.MemberHistory n
    WHERE n.modelCode = h.modelCode AND n.entityCode = h.entityCode AND n.memberCode = h.memberCode AND n.version > h.version)`,
  changeRequests: `FROM mdm.ChangeRequest c WHERE c.state <> 'pending' AND c.updatedAt < @cut
    AND NOT EXISTS (SELECT 1 FROM mdm.MemberHistory h WHERE h.changeRequestId = c.id)`,
  securityLog: 'FROM mdm.SecurityLog WHERE at < @cut',
  // Entity and hierarchy releases alike; `code` is the entity or hierarchy code. A release of a model version (E12) is kept.
  releases: `FROM (SELECT 'entity' AS kind, r.modelCode, r.entityCode AS code, r.number, r.publishedAt FROM mdm.Release r WHERE r.publishedAt < @cut AND r.modelVersion IS NULL
      AND r.number < (SELECT MAX(x.number) FROM mdm.Release x WHERE x.modelCode = r.modelCode AND x.entityCode = r.entityCode)
    UNION ALL SELECT 'hierarchy', r.modelCode, r.hierarchyCode, r.number, r.publishedAt FROM mdm.HierarchyRelease r WHERE r.publishedAt < @cut AND r.modelVersion IS NULL
      AND r.number < (SELECT MAX(x.number) FROM mdm.HierarchyRelease x WHERE x.modelCode = r.modelCode AND x.hierarchyCode = r.hierarchyCode)) r`,
  outbox: `FROM mdm.Outbox WHERE state = 'done' AND at < @cut`,
  attachments: `FROM mdm.ChangeRequestAttachment a JOIN mdm.ChangeRequest c ON c.id = a.changeRequestId WHERE c.state <> 'pending' AND c.updatedAt < @cut`,
};

async function count(db: sql.ConnectionPool, p: PolicyRow): Promise<number> {
  const r = await db.request().input('cut', sql.DateTime2(3), p.cutoff).query<{ n: number }>(`SELECT COUNT(*) AS n ${FROM[p.category]}`);
  return r.recordset[0].n;
}

/** Deletes one batch of a row-based category; returns how many rows went. */
async function deleteBatch(db: sql.ConnectionPool, p: PolicyRow): Promise<number> {
  const req = db.request().input('cut', sql.DateTime2(3), p.cutoff).input('b', sql.Int, BATCH);
  if (p.category === 'history') return (await req.query(`DELETE TOP (@b) h ${FROM.history}`)).rowsAffected[0] ?? 0;
  if (p.category === 'outbox') return (await req.query(`DELETE TOP (@b) ${FROM.outbox}`)).rowsAffected[0] ?? 0;
  // Files are up to 2 MB each: a small batch keeps one statement well inside the time limit (review fix).
  if (p.category === 'attachments') return (await req.input('fb', sql.Int, FILE_BATCH).query(`DELETE TOP (@fb) a ${FROM.attachments}`)).rowsAffected[0] ?? 0;
  if (p.category === 'securityLog') {
    return (await req.query<{ deleted: number }>('EXEC mdm.PurgeSecurityLog @cutoff = @cut, @batch = @b')).recordset[0].deleted;
  }
  const r = await req.query<{ n: number }>(`SET XACT_ABORT ON;
    BEGIN TRAN;
    DECLARE @ids TABLE (id uniqueidentifier PRIMARY KEY);
    INSERT INTO @ids SELECT TOP (@b) c.id ${FROM.changeRequests};
    DELETE FROM mdm.ChangeRequestComment WHERE changeRequestId IN (SELECT id FROM @ids);
    DELETE FROM mdm.ChangeRequest WHERE id IN (SELECT id FROM @ids);
    COMMIT;
    SELECT COUNT(*) AS n FROM @ids;`);
  return r.recordset[0].n;
}

/** Removes expired releases: their snapshot rows in batches, then the release row. A missing pub table is skipped. */
async function pruneReleases(db: sql.ConnectionPool, p: PolicyRow, deadline: number): Promise<{ n: number; complete: boolean }> {
  let n = 0;
  for (;;) {
    const r = await db.request().input('cut', sql.DateTime2(3), p.cutoff)
      .query<{ kind: 'entity' | 'hierarchy'; modelCode: string; code: string; number: number }>(`SELECT TOP (50) r.kind, r.modelCode, r.code, r.number ${FROM.releases} ORDER BY r.publishedAt`);
    if (!r.recordset.length) return { n, complete: true };
    for (const rel of r.recordset) {
      const table = publicationTableName(rel.modelCode, rel.code);
      const exists = (await db.request().input('t', sql.NVarChar(300), table).query<{ id: number | null }>('SELECT OBJECT_ID(@t) AS id')).recordset[0].id;
      for (let gone = BATCH; exists !== null && gone === BATCH;) {
        if (Date.now() > deadline) return { n, complete: false };
        gone = (await db.request().input('n', sql.Int, rel.number).input('b', sql.Int, BATCH)
          .query(`DELETE TOP (@b) FROM ${table} WHERE releaseNumber = @n`)).rowsAffected[0] ?? 0;
      }
      await db.request().input('m', sql.NVarChar(64), rel.modelCode).input('c', sql.NVarChar(64), rel.code).input('n', sql.Int, rel.number)
        .query(rel.kind === 'entity' ? 'DELETE FROM mdm.Release WHERE modelCode = @m AND entityCode = @c AND number = @n'
          : 'DELETE FROM mdm.HierarchyRelease WHERE modelCode = @m AND hierarchyCode = @c AND number = @n');
      n += 1;
      if (Date.now() > deadline) return { n, complete: false };
    }
  }
}

/** Counts (dry run) or deletes what every policy expires, starting no new batch after `deadline` (epoch ms). */
export async function runRetention(db: sql.ConnectionPool, dryRun: boolean, deadline: number): Promise<RetentionRun> {
  const run: RetentionRun = { dryRun, complete: true, categories: [] };
  for (const p of await policies(db)) {
    let n = 0;
    if (dryRun) n = await count(db, p);
    else if (p.category === 'releases') {
      const r = await pruneReleases(db, p, deadline);
      n = r.n;
      run.complete = r.complete;
    } else {
      for (;;) {
        if (Date.now() > deadline) { run.complete = false; break; }
        const d = await deleteBatch(db, p);
        n += d;
        if (d < (p.category === 'attachments' ? FILE_BATCH : BATCH)) break;
      }
    }
    run.categories.push({ category: p.category, keepDays: p.keepDays, cutoff: p.cutoff.toISOString(), count: n });
    if (!run.complete) break;
  }
  return run;
}
