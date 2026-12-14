// Deployed start-up: the Fabric SQL database has no ops path from a laptop (no SQL token for the CLI),
// so the app identity (db_owner as the item owner) migrates it and seeds the first administrator.
import sql from 'mssql';
import { migrate } from './migrate.js';
import { writeLog } from './mdm/security-log.js';

const LOCK_TIMEOUT_MS = 120_000;

/**
 * Applies pending migrations and, when `bootstrapAdmin` is set and the database was never bootstrapped, grants
 * that email the global administrator role (logged as granted by `bootstrap`) and records it in mdm.Bootstrap,
 * so revoking every administrator later does not re-grant. Serialized across
 * instances with an app lock, so concurrent cold starts migrate and grant once.
 */
export async function prepareDatabase(db: sql.ConnectionPool, bootstrapAdmin: string | undefined): Promise<{ migrated: number[]; bootstrapped: boolean }> {
  const lock = new sql.Transaction(db);
  await lock.begin();
  try {
    const r = await lock.request().input('t', sql.Int, LOCK_TIMEOUT_MS)
      .query<{ rc: number }>(`DECLARE @rc int; EXEC @rc = sp_getapplock @Resource = N'mdm.prepare', @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = @t; SELECT @rc AS rc`);
    if (r.recordset[0].rc < 0) throw new Error(`Could not lock the database for preparation (sp_getapplock ${r.recordset[0].rc})`);
    const migrated = await migrate(db);
    const email = bootstrapAdmin?.trim().toLowerCase();
    let bootstrapped = false;
    if (email) {
      const g = await lock.request().input('e', sql.NVarChar(254), email).query<Record<string, unknown>>(`
        INSERT INTO mdm.RoleAssignment (userEmail, role, grantedBy, grantedAt)
        OUTPUT inserted.id, inserted.userEmail, inserted.role, inserted.modelCode, inserted.entityCode, inserted.scope1, inserted.scope2, inserted.scope3
        SELECT @e, 'administrator', 'bootstrap', SYSUTCDATETIME()
        WHERE NOT EXISTS (SELECT 1 FROM mdm.Bootstrap)`);
      if (g.recordset.length) {
        await writeLog(lock, { byEmail: 'bootstrap', action: 'grant', modelCode: null, entityCode: null, before: null, after: g.recordset[0] });
        await lock.request().query(`INSERT INTO mdm.Bootstrap DEFAULT VALUES`);
        bootstrapped = true;
      }
    }
    await lock.commit();
    return { migrated, bootstrapped };
  } catch (e) {
    await lock.rollback().catch(() => undefined);
    throw e;
  }
}
