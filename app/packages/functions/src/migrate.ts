import sql from 'mssql';
import { MIGRATIONS } from './migrations/index.js';

/** Applies every migration newer than the recorded SchemaVersion; returns the versions applied. */
export async function migrate(db: sql.ConnectionPool): Promise<number[]> {
  // Two queries: SQL Server binds every table in a batch, even inside an untaken CASE branch.
  const exists = (await db.request().query<{ x: number | null }>(`SELECT OBJECT_ID('mdm.SchemaVersion') AS x`)).recordset[0].x;
  const current = exists === null ? 0
    : (await db.request().query<{ v: number }>('SELECT ISNULL(MAX(version), 0) AS v FROM mdm.SchemaVersion')).recordset[0].v;
  const applied: number[] = [];
  for (const m of MIGRATIONS.filter((x) => x.version > current)) {
    const tx = new sql.Transaction(db);
    await tx.begin();
    try {
      for (const b of m.batches) await tx.request().batch(b);
      await tx.request().input('v', sql.Int, m.version).query('INSERT INTO mdm.SchemaVersion (version) VALUES (@v)');
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }
    applied.push(m.version);
  }
  return applied;
}
