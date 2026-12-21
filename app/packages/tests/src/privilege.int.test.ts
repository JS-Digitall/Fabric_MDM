import { beforeAll, describe, expect, test } from 'vitest';
import { applyAppGrants } from '../../functions/src/app-grants.js';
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

  test('the app login can create, fill and drop tables in the pub schema', async () => {
    const app = await sqlApp();
    const t = `pub.[${uniqueCode('x')}]`;
    await app.request().batch(`CREATE TABLE ${t} (id int NOT NULL PRIMARY KEY); ALTER TABLE ${t} ADD v int NULL; INSERT INTO ${t} (id) VALUES (1);`);
    await app.request().batch(`DROP TABLE ${t}`);
  });

  test('app grants skip schemas that belong to no model', async () => {
    const owner = await sqlAdmin();
    const stray = uniqueCode('zz');
    await owner.request().batch(`CREATE SCHEMA [${stray}] AUTHORIZATION dbo`);
    try {
      await applyAppGrants(owner, APP_USER);
      const app = await sqlApp();
      const r = await app.request().input('s', stray).query(`SELECT HAS_PERMS_BY_NAME(@s, 'SCHEMA', 'CONTROL') AS c, HAS_PERMS_BY_NAME('pub', 'SCHEMA', 'CONTROL') AS p`);
      expect(r.recordset[0]).toEqual({ c: 0, p: 1 });
    } finally {
      await owner.request().batch(`DROP SCHEMA [${stray}]`);
    }
  });

  test('the app login can only read mdm.SchemaVersion', async () => {
    const app = await sqlApp();
    await app.request().query(`SELECT TOP 1 version FROM mdm.SchemaVersion`);
    await expect(app.request().query(`INSERT INTO mdm.SchemaVersion (version) VALUES (-1)`)).rejects.toThrow(/permission/i);
    await expect(app.request().query(`DELETE FROM mdm.SchemaVersion WHERE version = -1`)).rejects.toThrow(/permission/i);
  });

  test('grants take mdm schema ownership away from the app user (phase-1 upgrade)', async () => {
    const owner = await sqlAdmin();
    const setOwner = (u: string) => owner.request().input('u', u)
      .query(`DECLARE @s nvarchar(400) = N'ALTER AUTHORIZATION ON SCHEMA::mdm TO ' + QUOTENAME(@u); EXEC sp_executesql @s`);
    const before = (await owner.request().query(`SELECT USER_NAME(principal_id) AS o FROM sys.schemas WHERE name = 'mdm'`)).recordset[0].o as string;
    try {
      await setOwner(APP_USER);
      await owner.request().input('u', APP_USER)
        .query(`DECLARE @s nvarchar(400) = N'GRANT INSERT ON mdm.SchemaVersion TO ' + QUOTENAME(@u); EXEC sp_executesql @s`);
      await applyAppGrants(owner, APP_USER);
      const app = await sqlApp();
      await expect(app.request().query(`UPDATE mdm.SecurityLog SET byEmail = byEmail`)).rejects.toThrow(/permission/i);
      await expect(app.request().batch(`ALTER TABLE mdm.Model ADD x int NULL`)).rejects.toThrow(/permission/i);
      await expect(app.request().query(`INSERT INTO mdm.SchemaVersion (version) VALUES (-1)`)).rejects.toThrow(/permission/i);
    } finally {
      if (before !== APP_USER) await setOwner(before);
      await applyAppGrants(owner, APP_USER);
    }
  });
});
