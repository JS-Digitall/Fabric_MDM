// Local/ops CLI: apply mdm migrations and optionally grant roles.
// Usage: node dist/src/cli/migrate.js [--app-user <name>] [--grant <email>:<role>[:<model>[:<entity>]]]...
// Reads MDM_SQL_ADMIN_CONNECTION (owner login), else MDM_SQL_CONNECTION (local) — deployed bootstrap comes in phase 5.
// --app-user applies the least-privilege grants to the app login's database user.
import sql from 'mssql';
import { applyAppGrants } from '../app-grants.js';
import { localConfig } from '../db.js';
import { migrate } from '../migrate.js';

const ROLES = new Set(['administrator', 'steward', 'requestor', 'approver', 'readonly']);

async function main(): Promise<void> {
  const conn = process.env.MDM_SQL_ADMIN_CONNECTION ?? process.env.MDM_SQL_CONNECTION;
  if (!conn) throw new Error('MDM_SQL_ADMIN_CONNECTION / MDM_SQL_CONNECTION is not set');
  const grants: string[] = [];
  let appUser: string | undefined;
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--grant' && args[i + 1]) grants.push(args[++i]);
    else if (args[i] === '--app-user' && args[i + 1]) appUser = args[++i];
    else throw new Error(`Unknown argument: ${args[i]}`);
  }
  // The app login must never be the one demoting itself.
  if (appUser && !process.env.MDM_SQL_ADMIN_CONNECTION) {
    throw new Error('--app-user needs MDM_SQL_ADMIN_CONNECTION (an owner login); see docs/dev-setup.md');
  }
  const db = await new sql.ConnectionPool(localConfig(conn)).connect();
  try {
    const applied = await migrate(db);
    console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Schema up to date');
    if (appUser) {
      await applyAppGrants(db, appUser);
      console.log(`App grants applied: ${appUser}`);
    }
    for (const g of grants) {
      const [rawEmail, role, model = null, entity = null] = g.split(':');
      const email = rawEmail?.trim().toLowerCase();
      if (!email || !ROLES.has(role)) throw new Error(`Invalid --grant: ${g}`);
      const r = await db.request()
        .input('e', sql.NVarChar(254), email).input('r', sql.NVarChar(20), role)
        .input('m', sql.NVarChar(64), model).input('n', sql.NVarChar(64), entity)
        .query(`IF NOT EXISTS (SELECT 1 FROM mdm.RoleAssignment WHERE userEmail = @e AND role = @r
                  AND ISNULL(modelCode, '') = ISNULL(@m, '') AND ISNULL(entityCode, '') = ISNULL(@n, '')
                  AND scope1 IS NULL AND scope2 IS NULL AND scope3 IS NULL)
                INSERT INTO mdm.RoleAssignment (userEmail, role, modelCode, entityCode, grantedBy, grantedAt)
                  VALUES (@e, @r, @m, @n, 'cli', SYSUTCDATETIME())`);
      console.log(`${r.rowsAffected[0] ? 'Granted' : 'Already granted'}: ${email} ${role}${model ? ` on ${model}${entity ? `.${entity}` : ''}` : ''}`);
    }
  } finally {
    await db.close();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
