import sql from 'mssql';
import type { RayfinContext, AudienceType } from '@microsoft/fabric-user-data-functions';
import type { Role } from '@rayfin-app/shared';
import { needsRefresh, tokenExpiresAt } from './sql-token.js';
import { prepareDatabase } from './bootstrap.js';

// tedious 20 calls this; it is missing in Node 20, and Fabric does not document which version it runs.
const P = Promise as unknown as { withResolvers?: () => object };
P.withResolvers ??= () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};

export type SqlContext = RayfinContext<Record<string, never>, AudienceType.Sql>;

/** The driver's default of 15 s is too short for publishing and migrating large entities. */
export const REQUEST_TIMEOUT_MS = 230_000;
/** The driver's default of 10 is used up by ten saves waiting for a lock, and then nobody can read either. */
export const POOL_MAX = 50;
/** A pool replaced by a token refresh stays open this long for requests still running on it. */
export const RETIRE_AFTER_MS = 240_000;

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
    localPool ??= new sql.ConnectionPool(localConfig(local)).connect().catch((e) => {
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
  return new sql.ConnectionPool(tokenConfig(server, database, token)).connect();
}

export function localConfig(connectionString: string): sql.config {
  return { ...sql.ConnectionPool.parseConnectionString(connectionString), requestTimeout: REQUEST_TIMEOUT_MS, pool: { max: POOL_MAX } };
}

export function tokenConfig(server: string, database: string, token: string): sql.config {
  return {
    server,
    database,
    requestTimeout: REQUEST_TIMEOUT_MS,
    pool: { max: POOL_MAX },
    options: { encrypt: true },
    authentication: { type: 'azure-active-directory-access-token', options: { token } },
  };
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
  userId: string;
  assignments: Assignment[];
}

/**
 * Roles for the host-verified caller (see callerIdentity); never trust an identity passed as input.
 * Binds unbound email grants to the caller's user id and keeps bound rows' email current, so roles
 * follow the person, not the address. One round trip; the updates run only when something changes.
 */
export async function loadCaller(db: sql.ConnectionPool, who: { email: string; userId: string }): Promise<CallerRoles> {
  const email = who.email.trim().toLowerCase(); // userEmail is stored normalized (CHECK), so the index applies
  const r = await db.request().input('email', sql.NVarChar(254), email).input('sub', sql.NVarChar(128), who.userId)
    .query<Assignment>(`
      IF EXISTS (SELECT 1 FROM mdm.RoleAssignment WHERE userId IS NULL AND userEmail = @email)
         OR EXISTS (SELECT 1 FROM mdm.RoleAssignment WHERE userId = @sub AND userEmail <> @email)
      BEGIN
      BEGIN TRY
        BEGIN TRANSACTION;
        UPDATE mdm.RoleAssignment SET userId = @sub WHERE userId IS NULL AND userEmail = @email;
        UPDATE mdm.ChangeRequest SET requestedById = @sub WHERE requestedById IS NULL AND requestedBy = @email AND state = 'pending';
        UPDATE mdm.RoleAssignment SET userEmail = @email WHERE userId = @sub AND userEmail <> @email;
        COMMIT;
      END TRY
      BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        THROW;
      END CATCH
      END;
      SELECT id, role, modelCode, entityCode, scope1, scope2, scope3, grantedBy, grantedAt
      FROM mdm.RoleAssignment WHERE userId = @sub`);
  return { email, userId: who.userId, assignments: r.recordset };
}
