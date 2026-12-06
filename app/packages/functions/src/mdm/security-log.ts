// Append-only audit of security changes (the app login may only SELECT/INSERT mdm.SecurityLog).
import sql from 'mssql';
import type { SecurityLogEntry } from '@rayfin-app/shared';

export async function writeLog(tx: sql.Transaction, e: {
  byEmail: string; action: SecurityLogEntry['action']; modelCode: string | null; entityCode: string | null; before: unknown; after: unknown;
}): Promise<void> {
  await tx.request().input('by', sql.NVarChar(254), e.byEmail).input('a', sql.NVarChar(12), e.action)
    .input('m', sql.NVarChar(64), e.modelCode).input('e', sql.NVarChar(64), e.entityCode)
    .input('b', sql.NVarChar(sql.MAX), JSON.stringify(e.before ?? null)).input('x', sql.NVarChar(sql.MAX), JSON.stringify(e.after ?? null))
    .query('INSERT INTO mdm.SecurityLog (byEmail, action, modelCode, entityCode, [before], [after]) VALUES (@by, @a, @m, @e, @b, @x)');
}
