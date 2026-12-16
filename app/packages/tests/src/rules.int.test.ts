import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, Result, RuleDefinition } from '@rayfin-app/shared';
import { MIGRATIONS } from '../../functions/src/migrations/index.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;

const V16 = MIGRATIONS.find((x) => x.version === 16)!.batches;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const def = (field = 'city'): RuleDefinition => ({ when: null, then: [{ kind: 'required', field }], else: [], severity: 'error' });
const ref = () => ({ modelCode: m, entityCode: 'Customer' });
const save = (c: TestClient, x: { id?: string; name: string; description?: string; enabled?: boolean; priority?: number; definition?: RuleDefinition }) =>
  c.functions.saveBusinessRule.invoke({ input: { ...ref(), enabled: true, priority: 10, definition: def(), ...x } });
const list = async () => {
  const r = await admin.functions.listBusinessRules.invoke({ input: ref() });
  if (!r.ok) throw new Error('list failed');
  return r.value;
};
const changedAt = async () => (await (await sqlAdmin()).request().query(
  `SELECT e.rulesChangedAt AS t FROM mdm.Entity e JOIN mdm.Model m ON m.id = e.modelId WHERE m.code = '${m}' AND e.code = 'Customer'`)).recordset[0].t as Date | null;

beforeAll(async () => {
  m = uniqueCode('rul');
  await grant('admin@example.com', 'administrator');
  await grant('steward@example.com', 'steward', { model: m });
  admin = await signInAs('admin@example.com');
  steward = await signInAs('steward@example.com');
  expect((await admin.functions.createModel.invoke({ input: { code: m, name: 'CRM' } })).ok).toBe(true);
  expect((await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } })).ok).toBe(true);
  for (const code of ['city', 'vat']) {
    const r = await admin.functions.addAttribute.invoke({ input: { ...ref(), attribute: { code, name: code, dataType: 'text', length: 50, mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null } } as never });
    expect(r.ok).toBe(true);
  }
});

describe('business rule management', () => {
  test('save, list, update and delete as administrator; each change marks rulesChangedAt', async () => {
    expect(await changedAt()).toBeNull();
    const r = await save(admin, { name: 'City needed', description: 'why', priority: 5 });
    expect(errorsOf(r)).toEqual([]);
    const id = r.ok ? r.value.id : '';
    const t1 = await changedAt();
    expect(t1).not.toBeNull();
    expect((await list()).map((x) => [x.name, x.priority, x.enabled, x.updatedBy])).toEqual([['City needed', 5, true, 'admin@example.com']]);
    const u = await save(admin, { id, name: 'City must be set', enabled: false, priority: 7 });
    expect(u.ok && [u.value.id, u.value.name, u.value.enabled]).toEqual([id, 'City must be set', false]);
    expect((await changedAt())!.getTime()).toBeGreaterThanOrEqual(t1!.getTime());
    expect((await list()).map((x) => x.name)).toEqual(['City must be set']);
    expect(errorsOf(await admin.functions.deleteBusinessRule.invoke({ input: { ...ref(), id } }))).toEqual([]);
    expect(await list()).toEqual([]);
    expect((await admin.functions.deleteBusinessRule.invoke({ input: { ...ref(), id } })).ok).toBe(false);
    const log = (await (await sqlAdmin()).request().query(`SELECT action FROM mdm.SecurityLog WHERE modelCode = '${m}' AND action = 'businessRule'`)).recordset;
    expect(log).toHaveLength(3);
  });

  test('a steward is forbidden', async () => {
    await expect(save(steward, { name: 'x' })).rejects.toThrow(/Forbidden/);
    await expect(steward.functions.listBusinessRules.invoke({ input: ref() })).rejects.toThrow(/Forbidden/);
  });

  test('an invalid definition returns the field errors of checkDefinition; a duplicate name is refused', async () => {
    const bad = await save(admin, { name: 'Bad', definition: def('nope') });
    expect(bad.ok).toBe(false);
    expect(errorsOf(bad).length).toBeGreaterThan(0);
    expect(errorsOf(await save(admin, { name: ' ' }))).toContain('name:invalid');
    expect(errorsOf(await save(admin, { name: 'Dup' }))).toEqual([]);
    expect(errorsOf(await save(admin, { name: 'dup' }))).toEqual(['name:duplicate']);
  });

  test('an attribute used by an enabled rule cannot be retired until the rule is disabled', async () => {
    const r = await save(admin, { name: 'Vat needed', definition: def('vat') });
    const id = r.ok ? r.value.id : '';
    const retire = () => admin.functions.updateAttribute.invoke({ input: { ...ref(), code: 'vat', retired: true } as never });
    const refused = await retire();
    expect(!refused.ok && refused.errors[0].message + JSON.stringify(refused.errors[0].params)).toContain('Vat needed');
    expect((await save(admin, { id, name: 'Vat needed', enabled: false, definition: def('vat') })).ok).toBe(true);
    expect(errorsOf(await retire())).toEqual([]);
  });
});

describe('validation columns', () => {
  const cols = async (entity: string) => (await (await sqlAdmin()).request().query(
    `SELECT c.name, d.definition FROM sys.columns c LEFT JOIN sys.default_constraints d ON d.object_id = c.default_object_id
     WHERE c.object_id = OBJECT_ID('[${m}].[${entity}]') AND c.name LIKE 'validation%'`)).recordset;

  test('a new entity table has them, defaulting to notValidated', async () => {
    const db = await sqlAdmin();
    await db.request().query(`INSERT INTO [${m}].[Customer] (code) VALUES ('N1')`);
    const r = await db.request().query(`SELECT validationStatus, validationIssues FROM [${m}].[Customer] WHERE code = 'N1'`);
    expect(r.recordset[0]).toEqual({ validationStatus: 'notValidated', validationIssues: null });
  });

  test('migration 16 adds them to an entity table created before it, once', async () => {
    const db = await sqlAdmin();
    expect((await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Old', name: 'Old', isReference: false } })).ok).toBe(true);
    await db.request().query(`INSERT INTO [${m}].[Old] (code) VALUES ('O1')`);
    const [dflt] = (await cols('Old')).filter((c) => c.name === 'validationStatus');
    expect(dflt.definition).toContain('notValidated');
    await db.request().query(`DECLARE @n sysname = (SELECT d.name FROM sys.default_constraints d JOIN sys.columns c ON c.default_object_id = d.object_id
      WHERE c.object_id = OBJECT_ID('[${m}].[Old]') AND c.name = 'validationStatus');
      EXEC('ALTER TABLE [${m}].[Old] DROP CONSTRAINT ' + @n);
      ALTER TABLE [${m}].[Old] DROP COLUMN validationStatus, validationIssues;`);
    expect(await cols('Old')).toEqual([]);
    const batch = V16.find((b) => b.includes('ADD validationStatus'))!;
    await db.request().batch(batch);
    await db.request().batch(batch); // skips tables that already have them
    expect((await db.request().query(`SELECT validationStatus FROM [${m}].[Old] WHERE code = 'O1'`)).recordset[0].validationStatus).toBe('notValidated');
  });

  test('migration 16 refuses to run while a user attribute is named like a new column', async () => {
    const db = await sqlAdmin();
    const guard = V16.find((b) => b.includes('THROW 50000'))!;
    await db.request().batch(guard); // no clash
    const where = `entityId = (SELECT e.id FROM mdm.Entity e JOIN mdm.Model mo ON mo.id = e.modelId WHERE mo.code = '${m}' AND e.code = 'Customer')`;
    await db.request().query(`INSERT INTO mdm.Attribute (entityId, code, name, dataType, length) SELECT id, 'VALIDATIONSTATUS', 'x', 'text', 10 FROM mdm.Entity WHERE ${where.replace('entityId =', 'id =')}`);
    try {
      await expect(db.request().batch(guard)).rejects.toThrow(new RegExp(`${m}\\.Customer\\.VALIDATIONSTATUS.*Rename that attribute`));
    } finally {
      await db.request().query(`DELETE FROM mdm.Attribute WHERE ${where} AND code = 'VALIDATIONSTATUS'`);
    }
  });
});
