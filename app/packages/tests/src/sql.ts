import sql from 'mssql';
import { fileURLToPath } from 'node:url';

// Local connection strings live in packages/tests/.env.local (git-ignored).
const envFile = fileURLToPath(new URL('../.env.local', import.meta.url));
if (!process.env.MDM_SQL_ADMIN_CONNECTION) process.loadEnvFile(envFile);

let admin: Promise<sql.ConnectionPool> | undefined;
let app: Promise<sql.ConnectionPool> | undefined;

/** The app login's database user name, parsed from MDM_SQL_CONNECTION's User Id. */
export const APP_USER = /(?:^|;)\s*(?:user id|uid)\s*=\s*([^;]+)/i.exec(process.env.MDM_SQL_CONNECTION ?? '')?.[1].trim() ?? '';

/** Tests-only owner pool (MDM_SQL_ADMIN_CONNECTION) for reset, migration, seeding and asserting. */
export function sqlAdmin(): Promise<sql.ConnectionPool> {
  // Dropping the previous run's tables can take longer than the driver's default of 15 s.
  admin ??= new sql.ConnectionPool({ ...sql.ConnectionPool.parseConnectionString(process.env.MDM_SQL_ADMIN_CONNECTION!), requestTimeout: 120_000 }).connect();
  return admin;
}

/** Pool on the least-privilege app login (MDM_SQL_CONNECTION), as the Functions use it. */
export function sqlApp(): Promise<sql.ConnectionPool> {
  app ??= new sql.ConnectionPool(process.env.MDM_SQL_CONNECTION!).connect();
  return app;
}
