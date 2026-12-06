import { beforeAll, describe, expect, test } from 'vitest';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let admin: TestClient;
let steward: TestClient;

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  steward = await signInAs('steward@example.com');
});

/** Admin-created model with an entity; returns the model code. */
async function model(entity = 'Customer', isReference = false): Promise<string> {
  const code = uniqueCode('m');
  expect((await admin.functions.createModel.invoke({ input: { code, name: code } })).ok).toBe(true);
  expect((await admin.functions.createEntity.invoke({ input: { modelCode: code, code: entity, name: entity, isReference } })).ok).toBe(true);
  return code;
}

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;

const errorsOf = (r: { ok: boolean; errors?: { field: string | null; code: string }[] }) =>
  r.ok ? [] : r.errors!.map((e) => `${e.field}:${e.code}`);

describe('metadata functions', () => {
  test('admin creates model, entity and attributes; getCatalog shows them in displayOrder', async () => {
    const m = await model();
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'segment', dataType: 'text', length: 20, displayOrder: 2 }) } });
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'revenue', dataType: 'decimal', precision: 18, scale: 2, displayOrder: 1 }) } });
    const cat = await admin.functions.getCatalog.invoke({ input: {} });
    expect(cat.caller).toEqual({ email: 'admin@example.com', canCreateModels: true, assignments: [] });
    const e = cat.models.find((x) => x.code === m)!.entities.find((x) => x.code === 'Customer')!;
    expect(e.attributes.map((a) => a.code)).toEqual(['revenue', 'segment']);
    expect(e).toMatchObject({ canAdmin: true, canWrite: true, editMode: 'direct', scopeAttrs: [null, null, null] });
  });

  test('steward cannot create models or attributes', async () => {
    const m = await model();
    await grant('steward@example.com', 'steward', { model: m });
    await expect(steward.functions.createModel.invoke({ input: { code: uniqueCode('s'), name: 'x' } })).rejects.toThrow(/forbidden/i);
    await expect(steward.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'x', dataType: 'int' }) } }))
      .rejects.toThrow(/forbidden/i);
    const cat = await steward.functions.getCatalog.invoke({ input: {} });
    expect(cat.models.find((x) => x.code === m)?.entities[0]).toMatchObject({ canAdmin: false, canWrite: true });
  });

  test('user without assignments gets an empty catalog', async () => {
    const nobody = await signInAs('nobody@example.com');
    expect(await nobody.functions.getCatalog.invoke({ input: {} })).toEqual({ caller: { email: 'nobody@example.com', canCreateModels: false, assignments: [] }, models: [] });
  });

  test('reserved and invalid codes are field errors', async () => {
    expect(errorsOf(await admin.functions.createModel.invoke({ input: { code: 'mdm', name: 'x' } }))).toEqual(['code:invalid']);
    const m = await model();
    expect(errorsOf(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'v_x', name: 'x', isReference: false } }))).toEqual(['code:invalid']);
    for (const code of ['status', '9abc']) {
      expect(errorsOf(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code, dataType: 'int' }) } })))
        .toEqual(['code:invalid']);
    }
  });

  test('duplicate entity code differing only in case is refused', async () => {
    const m = await model();
    expect(errorsOf(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'customer', name: 'x', isReference: false } }))).toEqual(['code:duplicate']);
  });

  test('reference attribute creates an FK to the target code', async () => {
    const m = await model('Region', true);
    await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
    const r = await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'region', dataType: 'reference', reference: { modelCode: m, entityCode: 'Region' } }) } });
    expect(r.ok).toBe(true);
    const fk = await (await sqlAdmin()).request().input('t', `${m}.Customer`)
      .query(`SELECT COUNT(*) AS n FROM sys.foreign_keys WHERE parent_object_id = OBJECT_ID(@t)`);
    expect(fk.recordset[0].n).toBe(1);
    const missing = await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'x', dataType: 'reference', reference: { modelCode: m, entityCode: 'Nope' } }) } });
    expect(errorsOf(missing)).toEqual(['reference:reference']);
  });

  test('mandatory attribute on populated entity needs a default', async () => {
    const m = await model();
    const db = await sqlAdmin();
    for (const c of ['A', 'B']) await db.request().input('c', c).query(`INSERT INTO [${m}].[Customer] (code) VALUES (@c)`);
    const without = await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'qty', dataType: 'int', mandatory: true }) } });
    expect(errorsOf(without)).toEqual(['defaultValue:required']);
    const col = await db.request().input('t', `${m}.Customer`).query(`SELECT COUNT(*) AS n FROM sys.columns WHERE object_id = OBJECT_ID(@t) AND name = 'qty'`);
    expect(col.recordset[0].n).toBe(0);
    const withDefault = await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'qty', dataType: 'int', mandatory: true, defaultValue: '0' }) } });
    expect(withDefault.ok).toBe(true);
    expect((await db.request().query(`SELECT COUNT(*) AS n FROM [${m}].[Customer] WHERE qty = 0`)).recordset[0].n).toBe(2);
  });

  test('mandatory Yes/No attribute on populated entity takes a "true" default and backfills', async () => {
    const m = await model();
    const db = await sqlAdmin();
    for (const c of ['A', 'B']) await db.request().input('c', c).query(`INSERT INTO [${m}].[Customer] (code) VALUES (@c)`);
    const r = await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'vip', dataType: 'bool', mandatory: true, defaultValue: 'true' }) } });
    expect(errorsOf(r)).toEqual([]);
    expect((await db.request().query(`SELECT COUNT(*) AS n FROM [${m}].[Customer] WHERE vip = 1`)).recordset[0].n).toBe(2);
  });

  test('a reference may only target an entity the admin can read', async () => {
    const mine = await model();
    const other = await model('Secret');
    await grant('modeladmin@example.com', 'administrator', { model: mine });
    const modelAdmin = await signInAs('modeladmin@example.com');
    const ownRef = await modelAdmin.functions.addAttribute.invoke({ input: { modelCode: mine, entityCode: 'Customer',
      attribute: attr({ code: 'parent', dataType: 'reference', reference: { modelCode: mine, entityCode: 'Customer' } }) } });
    expect(errorsOf(ownRef)).toEqual([]);
    await expect(modelAdmin.functions.addAttribute.invoke({ input: { modelCode: mine, entityCode: 'Customer',
      attribute: attr({ code: 'leak', dataType: 'reference', reference: { modelCode: other, entityCode: 'Secret' }, mandatory: false }) } }))
      .rejects.toThrow(/forbidden/i);
  });

  test('decimal precision 39 and text length 0 are field errors', async () => {
    const m = await model();
    expect(errorsOf(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'd', dataType: 'decimal', precision: 39, scale: 2 }) } })))
      .toEqual(['precision:range']);
    expect(errorsOf(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 't', dataType: 'text', length: 0 }) } })))
      .toEqual(['length:range']);
  });

  test('setScopeAttrs recomputes scope1 from the referenced code', async () => {
    const m = await model('Region', true);
    await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'region', dataType: 'reference', reference: { modelCode: m, entityCode: 'Region' } }) } });
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'segment', dataType: 'text', length: 20 }) } });
    const db = await sqlAdmin();
    await db.request().query(`INSERT INTO [${m}].[Region] (code) VALUES ('EMEA'); INSERT INTO [${m}].[Customer] (code, region) VALUES ('C1', 'EMEA')`);
    expect(errorsOf(await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['segment', null, null] } })))
      .toEqual(['scopeAttrs:invalid']);
    const r = await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['region', null, null] } });
    expect(r.ok && r.value.scopeAttrs).toEqual(['region', null, null]);
    expect((await db.request().query(`SELECT scope1 FROM [${m}].[Customer] WHERE code = 'C1'`)).recordset[0].scope1).toBe('EMEA');
  });

  test('invalid default value for the type is a field error', async () => {
    const m = await model();
    expect(errorsOf(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'n', dataType: 'int', defaultValue: 'abc' }) } })))
      .toEqual(['defaultValue:type']);
  });

  test('updateAttribute changes display properties only', async () => {
    const m = await model();
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'segment', dataType: 'text', length: 20 }) } });
    const r = await admin.functions.updateAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', code: 'segment', name: 'Segment', displayWidth: 140 } });
    expect(r.ok && r.value).toMatchObject({ code: 'segment', name: 'Segment', displayWidth: 140, length: 20 });
  });
});
