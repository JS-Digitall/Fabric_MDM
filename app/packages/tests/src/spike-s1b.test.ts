// SPIKE S1b (throwaway): Functions are the only path to the MDM SQL database.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { signInAs } from './client.js';
import { sqlAdmin } from './sql.js';

const run = Date.now().toString(36);

beforeAll(async () => {
  const db = await sqlAdmin();
  await db.batch(`
    IF SCHEMA_ID('spike') IS NULL EXEC('CREATE SCHEMA spike');
    IF SCHEMA_ID('mdm') IS NULL EXEC('CREATE SCHEMA mdm');
    IF OBJECT_ID('spike.Customer') IS NULL CREATE TABLE spike.Customer (
      id uniqueidentifier NOT NULL PRIMARY KEY DEFAULT NEWID(),
      code nvarchar(100) NOT NULL UNIQUE, name nvarchar(200) NULL, scope1 nvarchar(100) NOT NULL);
    IF OBJECT_ID('mdm.RoleAssignment') IS NULL CREATE TABLE mdm.RoleAssignment (
      id uniqueidentifier NOT NULL PRIMARY KEY DEFAULT NEWID(),
      userEmail nvarchar(254) NOT NULL, role nvarchar(20) NOT NULL,
      modelCode nvarchar(64) NULL, entityCode nvarchar(64) NULL,
      scope1 nvarchar(100) NULL, scope2 nvarchar(100) NULL, scope3 nvarchar(100) NULL);
    DELETE mdm.RoleAssignment WHERE userEmail IN ('steward@example.com','reader@example.com');
    INSERT mdm.RoleAssignment (userEmail, role, scope1) VALUES
      ('steward@example.com','steward','EMEA'), ('reader@example.com','readonly',NULL);`);
});

afterAll(async () => (await sqlAdmin()).close());

async function rowExists(code: string): Promise<boolean> {
  const r = await (await sqlAdmin()).request().input('c', code)
    .query('SELECT COUNT(*) AS n FROM spike.Customer WHERE code = @c');
  return r.recordset[0].n === 1;
}

test('steward saves in own scope via function', async () => {
  const c = await signInAs('steward@example.com');
  expect(await c.functions.spikeS1bSave.invoke({ code: `C1-${run}`, name: 'n', scope1: 'EMEA' })).toEqual({ ok: true });
  expect(await rowExists(`C1-${run}`)).toBe(true);
});

test('steward blocked outside scope via function', async () => {
  const c = await signInAs('steward@example.com');
  expect((await c.functions.spikeS1bSave.invoke({ code: `C2-${run}`, name: 'n', scope1: 'APAC' })).ok).toBe(false);
  expect(await rowExists(`C2-${run}`)).toBe(false);
});

test('readonly blocked via function', async () => {
  const c = await signInAs('reader@example.com');
  expect((await c.functions.spikeS1bSave.invoke({ code: `C3-${run}`, name: 'n', scope1: 'EMEA' })).ok).toBe(false);
  expect(await rowExists(`C3-${run}`)).toBe(false);
});

test('no Rayfin data path exists for MDM tables', async () => {
  const c = await signInAs('steward@example.com');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await expect((c.data as any).Customer.select(['id']).execute()).rejects.toThrow();
});

test('injection is inert', async () => {
  const c = await signInAs('steward@example.com');
  const evil = `x${run}'); DROP TABLE spike.Customer;--`;
  expect(await c.functions.spikeS1bSave.invoke({ code: evil, name: 'n', scope1: 'EMEA' })).toEqual({ ok: true });
  expect(await rowExists(evil)).toBe(true);
});
