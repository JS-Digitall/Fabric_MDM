import { beforeAll, describe, expect, test } from 'vitest';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { APP_USER, sqlAdmin, sqlApp } from './sql.js';

let admin: TestClient;

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
});

describe('least-privilege app login', () => {
  test('the app login is not db_owner', async () => {
    const r = await (await sqlApp()).request().query(`SELECT IS_ROLEMEMBER('db_owner') AS o`);
    expect(r.recordset[0].o).toBe(0);
  });

  test('the app login cannot alter mdm tables', async () => {
    await expect((await sqlApp()).request().batch(`ALTER TABLE mdm.Model ADD x int NULL`)).rejects.toThrow(/permission/i);
  });

  test('the security log is append-only for the app login', async () => {
    const app = await sqlApp();
    await app.request().query(`INSERT INTO mdm.SecurityLog (byEmail, action) VALUES ('t@example.com', 'grant')`);
    await expect(app.request().query(`UPDATE mdm.SecurityLog SET byEmail = 'x'`)).rejects.toThrow(/permission/i);
    await expect(app.request().query(`DELETE FROM mdm.SecurityLog`)).rejects.toThrow(/permission/i);
  });

  test('model schemas created through Functions are owned by the app user', async () => {
    const m = uniqueCode('p');
    expect((await admin.functions.createModel.invoke({ input: { code: m, name: m } })).ok).toBe(true);
    expect((await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Thing', name: 'Thing', isReference: false } })).ok).toBe(true);
    const r = await (await sqlAdmin()).request().input('s', m)
      .query(`SELECT USER_NAME(principal_id) AS owner FROM sys.schemas WHERE name = @s`);
    expect(APP_USER).not.toBe('');
    expect(r.recordset[0].owner).toBe(APP_USER);
  });
});
