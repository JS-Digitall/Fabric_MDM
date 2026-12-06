import { expect, test } from 'vitest';
import { migrate } from '../../functions/src/migrate.js';
import { sqlAdmin } from './sql.js';

test('migrate twice applies nothing the second time', async () => {
  expect(await migrate(await sqlAdmin())).toEqual([]);
});

test('role assignment emails must be stored normalized', async () => {
  const db = await sqlAdmin();
  await expect(db.request().input('e', ' Admin@Example.com')
    .query(`INSERT INTO mdm.RoleAssignment (userEmail, role) VALUES (@e, 'administrator')`)).rejects.toThrow(/CHECK/i);
});
