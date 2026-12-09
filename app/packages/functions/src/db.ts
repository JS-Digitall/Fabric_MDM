import sql from 'mssql';
import type { RayfinContext, AudienceType } from '@microsoft/fabric-user-data-functions';
import type { Role } from '@rayfin-app/shared';
import { needsRefresh, tokenExpiresAt } from './sql-token.js';
import { prepareDatabase } from './bootstrap.js';

export type SqlContext = RayfinContext<Record<string, never>, AudienceType.Sql>;

/** A pool replaced by a token refresh stays open this long for requests still running on it. */
const RETIRE_AFTER_MS = 60_000;

let localPool: Promise<sql.ConnectionPool> | undefined;
let tokenPool: { pool: Promise<sql.ConnectionPool>; expiresAt: number | null } | undefined;
let prepared: Promise<void> | undefined;

/**
 * A deployment setting: the Rayfin secret of that name, else the environment variable
 * (rayfin-local passes its env through). Names: MDM_SQL_CONNECTION (local only),
 * MDM_SQL_SERVER, MDM_SQL_DATABASE, MDM_BOOTSTRAP_ADMIN.
 */
export function setting(ctx: SqlContext, name: string): string | undefined {
  // Not modelled in rayfin.yml on purpose: the same build runs locally where none are declared.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const v = ctx.getSecret(name) ?? process.env[name];
  return v?.trim() ? v.trim() : undefined;
}

/**
 * The only door to the MDM database. Local: SQL-auth connection string MDM_SQL_CONNECTION.
 * Deployed: the app identity's Entra token for the Fabric SQL database named by MDM_SQL_SERVER /
 * MDM_SQL_DATABASE; the pool is rebuilt with the invocation's fresh token before the old one expires.
 */
export function getPool(ctx: SqlContext): Promise<sql.ConnectionPool> {
  const local = setting(ctx, 'MDM_SQL_CONNECTION');
  if (local) {
    localPool ??= new sql.ConnectionPool(local).connect().catch((e) => {
      localPool = undefined;
      throw e;
    });
    return localPool;
  }
  if (!tokenPool || needsRefresh(tokenPool.expiresAt, Date.now())) {
    const old = tokenPool;
    const token = ctx.Tokens.Sql;
    const pool: Promise<sql.ConnectionPool> = connectWithToken(ctx, token).then(async (p) => {
      // Once per process; a failure is retried on the next pool.
      prepared ??= prepareDatabase(p, setting(ctx, 'MDM_BOOTSTRAP_ADMIN')).then((r) => {
        console.log(`[mdm] database prepared: migrations ${r.migrated.join(', ') || 'none'}, bootstrap admin ${r.bootstrapped ? 'granted' : 'not needed'}`);
      }).catch((e) => {
        prepared = undefined;
        throw e;
      });
      await prepared.catch(async (e: unknown) => {
        await p.close().catch(() => undefined);
        throw e;
      });
      return p;
    }).catch((e) => {
      if (tokenPool?.pool === pool) tokenPool = undefined;
      throw e;
    });
    tokenPool = { pool, expiresAt: tokenExpiresAt(token) };
    if (old) setTimeout(() => void old.pool.then((p) => p.close()).catch(() => undefined), RETIRE_AFTER_MS).unref();
  }
  return tokenPool.pool;
}

async function connectWithToken(ctx: SqlContext, token: string): Promise<sql.ConnectionPool> {
  const server = setting(ctx, 'MDM_SQL_SERVER');
  const database = setting(ctx, 'MDM_SQL_DATABASE');
  if (!server || !database) throw new Error('MDM_SQL_SERVER and MDM_SQL_DATABASE must be set (rayfin secret set)');
  return new sql.ConnectionPool({
    server,
    database,
    options: { encrypt: true },
    authentication: { type: 'azure-active-directory-access-token', options: { token } },
  }).connect();
}

export type { Role };

export interface Assignment {
  role: Role;
  modelCode: string | null;
  entityCode: string | null;
  scope1: string | null;
  scope2: string | null;
  scope3: string | null;
  // Loaded by loadCaller for getCatalog's "my assignments"; authz ignores them.
  id?: string;
  grantedBy?: string | null;
  grantedAt?: Date | null;
}

export interface CallerRoles {
  email: string;
  assignments: Assignment[];
}

/** Roles for the host-verified caller (see callerEmail); never trust an email passed as input. */
export async function loadCaller(db: sql.ConnectionPool, email: string): Promise<CallerRoles> {
  const normalized = email.trim().toLowerCase(); // userEmail is stored normalized (CHECK), so the index applies
  const r = await db.request().input('email', sql.NVarChar(254), normalized)
    .query<Assignment>(`SELECT id, role, modelCode, entityCode, scope1, scope2, scope3, grantedBy, grantedAt
                        FROM mdm.RoleAssignment WHERE userEmail = @email`);
  return { email: normalized, assignments: r.recordset };
}
