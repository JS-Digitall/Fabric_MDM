import sql from 'mssql';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { prepareDatabase } from '../../functions/src/bootstrap.js';
import { BOOTSTRAP_BACKFILL_BATCH } from '../../functions/src/migrations/index.js';
import { sqlAdmin } from './sql.js';

type AdminRow = { id: string; userEmail: string; role: string; modelCode: string | null; entityCode: string | null; grantedBy: string | null };
let saved: AdminRow[] = [];
let savedBootstrap = 0;
const resetBootstrap = async () => { await (await sqlAdmin()).request().query(`DELETE FROM mdm.Bootstrap`); };
const bootstrapRows = async () => (await (await sqlAdmin()).request().query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.Bootstrap`)).recordset[0].n;

// prepareDatabase only grants on a never-bootstrapped database; park the administrators and the marker earlier files created.
beforeAll(async () => {
  const db = await sqlAdmin();
  saved = (await db.request().query<AdminRow>(`SELECT id, userEmail, role, modelCode, entityCode, grantedBy FROM mdm.RoleAssignment WHERE role = 'administrator'`)).recordset;
  await db.request().query(`DELETE FROM mdm.RoleAssignment WHERE role = 'administrator'`);
  savedBootstrap = await bootstrapRows();
  await resetBootstrap();
});

afterAll(async () => {
  const db = await sqlAdmin();
  await db.request().query(`DELETE FROM mdm.RoleAssignment WHERE grantedBy = 'bootstrap'`);
  await resetBootstrap();
  for (let i = 0; i < savedBootstrap; i++) await db.request().query(`INSERT INTO mdm.Bootstrap DEFAULT VALUES`);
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

test('grants the bootstrap admin on a fresh database and records it', async () => {
  await resetBootstrap();
  await (await sqlAdmin()).request().query(`DELETE FROM mdm.RoleAssignment WHERE role = 'administrator'`);
  expect((await prepareDatabase(await sqlAdmin(), 'fresh@example.com')).bootstrapped).toBe(true);
  expect(await bootstrapRows()).toBe(1);
});

test('does not re-grant after every administrator was revoked', async () => {
  const db = await sqlAdmin();
  await db.request().query(`DELETE FROM mdm.RoleAssignment WHERE role = 'administrator'`);
  expect((await prepareDatabase(db, 'fresh@example.com')).bootstrapped).toBe(false);
  expect(await adminRows('fresh@example.com')).toEqual([]);
  expect(await bootstrapRows()).toBe(1);
});

// migrate() cannot stop at v8, so run v9's backfill batch itself on an emptied marker table.
test('v9 marks an existing database as bootstrapped', async () => {
  const db = await sqlAdmin();
  await resetBootstrap();
  await db.request().query(`INSERT INTO mdm.RoleAssignment (userEmail, role, grantedBy) VALUES ('existing@example.com', 'administrator', 'someone')`);
  await db.request().batch(BOOTSTRAP_BACKFILL_BATCH);
  expect(await bootstrapRows()).toBe(1);
});

test('does nothing once the database was bootstrapped', async () => {
  expect(await prepareDatabase(await sqlAdmin(), 'other@example.com')).toEqual({ migrated: [], bootstrapped: false });
  expect(await adminRows('other@example.com')).toEqual([]);
});

test('concurrent cold starts grant once', async () => {
  const db = await sqlAdmin();
  await resetBootstrap();
  await db.request().query(`DELETE FROM mdm.RoleAssignment WHERE role = 'administrator'`);
  const results = await Promise.all([prepareDatabase(db, 'race@example.com'), prepareDatabase(db, 'race@example.com')]);
  expect(results.filter((r) => r.bootstrapped)).toHaveLength(1);
  expect(await adminRows('race@example.com')).toHaveLength(1);
});
