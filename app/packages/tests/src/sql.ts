import sql from 'mssql';
import { fileURLToPath } from 'node:url';

// Local connection string lives in packages/tests/.env.local (git-ignored).
const envFile = fileURLToPath(new URL('../.env.local', import.meta.url));
if (!process.env.MDM_SQL_CONNECTION) process.loadEnvFile(envFile);

let pool: Promise<sql.ConnectionPool> | undefined;

/** Tests-only admin pool for seeding and asserting; the app itself never uses this. */
export function sqlAdmin(): Promise<sql.ConnectionPool> {
  pool ??= new sql.ConnectionPool(process.env.MDM_SQL_CONNECTION!).connect();
  return pool;
}
