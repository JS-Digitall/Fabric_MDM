import sql from 'mssql';
import type { Role } from '@rayfin-app/shared';
import { sqlAdmin } from './sql.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '.', '(local)']);

/**
 * Drops every user schema object so each test run starts from an empty, freshly migrated DB.
 * Guarded: only a localhost database named *_dev or *_test can be wiped.
 */
export async function resetDb(): Promise<void> {
  const db = await sqlAdmin();
  const server = (/(?:^|;)\s*(?:server|data source)\s*=\s*(?:tcp:)?([^;,\\]+)/i.exec(process.env.MDM_SQL_ADMIN_CONNECTION ?? '')?.[1] ?? '').trim().toLowerCase();
  const name = (await db.request().query<{ n: string }>('SELECT DB_NAME() AS n')).recordset[0].n;
  if (!LOCAL_HOSTS.has(server) || !/_(dev|test)$/i.test(name)) {
    throw new Error(`Refusing to reset database ${name} on ${server}: only localhost *_dev / *_test databases`);
  }
  await db.batch(`
    DECLARE @s nvarchar(max) = N'';
    SELECT @s += N'ALTER TABLE ' + QUOTENAME(SCHEMA_NAME(t.schema_id)) + N'.' + QUOTENAME(t.name)
               + N' DROP CONSTRAINT ' + QUOTENAME(f.name) + N';'
      FROM sys.foreign_keys f JOIN sys.tables t ON t.object_id = f.parent_object_id;
    EXEC sp_executesql @s;
    SET @s = N'';
    SELECT @s += N'DROP TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.tables;
    EXEC sp_executesql @s;
    SET @s = N'';
    SELECT @s += N'DROP PROCEDURE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' FROM sys.procedures;
    EXEC sp_executesql @s;
    SET @s = N'';
    SELECT @s += N'DROP SCHEMA ' + QUOTENAME(name) + N';' FROM sys.schemas
      WHERE schema_id BETWEEN 5 AND 16383;   -- user schemas only (1-4 = dbo/guest/INFORMATION_SCHEMA/sys, 16384+ = fixed roles)
    EXEC sp_executesql @s;`);
}

export interface GrantOptions { model?: string; entity?: string; scope1?: string; scope2?: string; scope3?: string; grantedBy?: string }

/** Inserts a role assignment directly (the role-assignment UI arrives in phase 2). */
export async function grant(email: string, role: Role, o: GrantOptions = {}): Promise<void> {
  await (await sqlAdmin()).request()
    .input('e', sql.NVarChar(254), email.trim().toLowerCase()).input('r', sql.NVarChar(20), role)
    .input('m', sql.NVarChar(64), o.model ?? null).input('n', sql.NVarChar(64), o.entity ?? null)
    .input('s1', sql.NVarChar(100), o.scope1 ?? null).input('s2', sql.NVarChar(100), o.scope2 ?? null)
    .input('s3', sql.NVarChar(100), o.scope3 ?? null)
    .input('g', sql.NVarChar(254), o.grantedBy?.trim().toLowerCase() ?? null)
    .query(`INSERT INTO mdm.RoleAssignment (userEmail, role, modelCode, entityCode, scope1, scope2, scope3, grantedBy, grantedAt)
            VALUES (@e, @r, @m, @n, @s1, @s2, @s3, @g, CASE WHEN @g IS NULL THEN NULL ELSE SYSUTCDATETIME() END)`);
}

let counter = 0;
/** Identifier-safe unique code for test isolation, at most 20 characters. */
export function uniqueCode(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`.slice(0, 20);
}
