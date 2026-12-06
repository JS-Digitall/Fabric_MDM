import sql from 'mssql';
import type { RayfinContext, AudienceType } from '@microsoft/fabric-user-data-functions';
import type { Role } from '@rayfin-app/shared';

export type SqlContext = RayfinContext<Record<string, never>, AudienceType.Sql>;

let pool: Promise<sql.ConnectionPool> | undefined;

/**
 * The only door to the MDM database. Local: SQL-auth connection string from
 * MDM_SQL_CONNECTION (env of the rayfin-local process). Deployed: the app identity's
 * Entra token for the Fabric SQL database named by MDM_SQL_SERVER / MDM_SQL_DATABASE.
 */
export function getPool(ctx: SqlContext): Promise<sql.ConnectionPool> {
  pool ??= connect(ctx).catch((e) => {
    pool = undefined;
    throw e;
  });
  return pool;
}

function connect(ctx: SqlContext): Promise<sql.ConnectionPool> {
  const local = process.env.MDM_SQL_CONNECTION;
  if (local) return new sql.ConnectionPool(local).connect();
  // shortcut: token is captured once per pool; add token refresh before deployed load testing (phase 5).
  return new sql.ConnectionPool({
    server: process.env.MDM_SQL_SERVER!,
    database: process.env.MDM_SQL_DATABASE!,
    options: { encrypt: true },
    authentication: { type: 'azure-active-directory-access-token', options: { token: ctx.Tokens.Sql } },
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
