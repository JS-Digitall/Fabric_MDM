import sql from 'mssql';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { prepareDatabase } from '../../functions/src/bootstrap.js';
import { sqlAdmin } from './sql.js';

type AdminRow = { id: string; userEmail: string; role: string; modelCode: string | null; entityCode: string | null; grantedBy: string | null };
let saved: AdminRow[] = [];

// prepareDatabase only grants when no administrator exists; park the ones earlier files created.
beforeAll(async () => {
  const db = await sqlAdmin();
  saved = (await db.request().query<AdminRow>(`SELECT id, userEmail, role, modelCode, entityCode, grantedBy FROM mdm.RoleAssignment WHERE role = 'administrator'`)).recordset;
  await db.request().query(`DELETE FROM mdm.RoleAssignment WHERE role = 'administrator'`);
});

afterAll(async () => {
  const db = await sqlAdmin();
  await db.request().query(`DELETE FROM mdm.RoleAssignment WHERE grantedBy = 'bootstrap'`);
  for (const r of saved) {
    await db.request().input('id', sql.UniqueIdentifier, r.id).input('e', r.userEmail).input('m', r.modelCode).input('n', r.entityCode).input('b', r.grantedBy)
      .query(`INSERT INTO mdm.RoleAssignment (id, userEmail, role, modelCode, entityCode, grantedBy) VALUES (@id, @e, 'administrator', @m, @n, @b)`);
  }
});

const adminRows = async (email: string) => (await (await sqlAdmin()).request().input('e', email)
  .query<{ grantedBy: string; modelCode: string | null }>(`SELECT grantedBy, modelCode FROM mdm.RoleAssignment WHERE role = 'administrator' AND userEmail = @e`)).recordset;

test('without a bootstrap admin it only migrates', async () => {
  expect(await prepareDatabase(await sqlAdmin(), undefined)).toEqual({ migrated: [], bootstrapped: false });
});

test('grants the bootstrap admin, normalized, when no administrator exists, and logs it', async () => {
  expect(await prepareDatabase(await sqlAdmin(), ' Boot@Example.com ')).toEqual({ migrated: [], bootstrapped: true });
  expect(await adminRows('boot@example.com')).toEqual([{ grantedBy: 'bootstrap', modelCode: null }]);
  const log = await (await sqlAdmin()).request()
    .query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.SecurityLog WHERE byEmail = 'bootstrap' AND action = 'grant' AND [after] LIKE '%boot@example.com%'`);
  expect(log.recordset[0].n).toBe(1);
});

test('does nothing once an administrator exists', async () => {
  expect(await prepareDatabase(await sqlAdmin(), 'other@example.com')).toEqual({ migrated: [], bootstrapped: false });
  expect(await adminRows('other@example.com')).toEqual([]);
});

test('concurrent cold starts grant once', async () => {
  const db = await sqlAdmin();
  await db.request().query(`DELETE FROM mdm.RoleAssignment WHERE role = 'administrator'`);
  const results = await Promise.all([prepareDatabase(db, 'race@example.com'), prepareDatabase(db, 'race@example.com')]);
  expect(results.filter((r) => r.bootstrapped)).toHaveLength(1);
  expect(await adminRows('race@example.com')).toHaveLength(1);
});
