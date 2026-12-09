import { expect, test } from 'vitest';
import { migrate } from '../../functions/src/migrate.js';
import { sqlAdmin } from './sql.js';

test('migrate twice applies nothing the second time', async () => {
  expect(await migrate(await sqlAdmin())).toEqual([]);
});

test('migration 7 creates the publication schema and the release table', async () => {
  const r = await (await sqlAdmin()).request().query(`SELECT SCHEMA_ID('pub') AS s, OBJECT_ID('mdm.Release') AS t`);
  expect(r.recordset[0].s).not.toBeNull();
  expect(r.recordset[0].t).not.toBeNull();
});

test('role assignment emails must be stored normalized', async () => {
  const db = await sqlAdmin();
  await expect(db.request().input('e', ' Admin@Example.com')
    .query(`INSERT INTO mdm.RoleAssignment (userEmail, role) VALUES (@e, 'administrator')`)).rejects.toThrow(/CHECK/i);
});
