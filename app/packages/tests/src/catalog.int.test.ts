import { beforeAll, describe, expect, test } from 'vitest';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';
import sql from 'mssql';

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
    expect(cat.caller).toMatchObject({ email: 'admin@example.com', canCreateModels: true });
    const e = cat.models.find((x) => x.code === m)!.entities.find((x) => x.code === 'Customer')!;
    expect(e.attributes.map((a) => a.code)).toEqual(['revenue', 'segment']);
    expect(e).toMatchObject({ canAdmin: true, canWrite: true, editMode: 'direct', scopeAttrs: [null, null, null] });
  });

  test('a refused call is a user error, so Fabric keeps its message', async () => {
    const err = await steward.functions.createModel.invoke({ input: { code: uniqueCode('s'), name: 'x' } }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/Forbidden: only a global administrator/);
    expect((err as Error).message).toMatch(/UserThrown/);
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
    expect(errorsOf(await admin.functions.createModel.invoke({ input: { code: 'Pub', name: 'x' } }))).toEqual(['code:invalid']);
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

  test('setEditMode switches mode; open requests lock direct and scope changes', async () => {
    const m = await model('Region', true);
    await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'region', dataType: 'reference', reference: { modelCode: m, entityCode: 'Region' } }) } });
    const k = { modelCode: m, entityCode: 'Customer' };
    const mode = (editMode: string) => admin.functions.setEditMode.invoke({ input: { ...k, editMode } as never });
    const scope = () => admin.functions.setScopeAttrs.invoke({ input: { ...k, scopeAttrs: ['region', null, null] } });
    expect(errorsOf(await mode('bogus'))).toEqual(['editMode:invalid']);
    expect((await mode('approval')).ok).toBe(true);
    expect((await mode('approval')).ok).toBe(true);
    expect((await admin.functions.getCatalog.invoke({ input: {} }))?.models.find((x) => x.code === m)?.entities.find((e) => e.code === 'Customer')?.editMode).toBe('approval');
    const db = await sqlAdmin();
    await db.request().input('m', m).query(`INSERT INTO [${m}].[Customer] (code) VALUES ('C1')`);
    const id = (await db.request().input('m', m).query<{ id: string }>(
      `INSERT INTO mdm.ChangeRequest (modelCode, entityCode, memberCode, kind, proposed, baseVersion, requestedBy)
       OUTPUT INSERTED.id VALUES (@m, 'Customer', 'C1', 'update', '{}', 1, 'someone@example.com')`)).recordset[0].id;
    const locked = await mode('direct');
    expect(errorsOf(locked)).toEqual(['editMode:invalid']);
    expect(!locked.ok && locked.errors[0].message).toBe('1 change requests are still open');
    expect(errorsOf(await scope())).toEqual(['scopeAttrs:invalid']);
    await db.request().input('id', id).query(`UPDATE mdm.ChangeRequest SET state = 'withdrawn' WHERE id = @id`);
    expect((await scope()).ok).toBe(true);
    expect((await mode('direct')).ok).toBe(true);
    await expect(steward.functions.setEditMode.invoke({ input: { ...k, editMode: 'approval' } })).rejects.toThrow(/Forbidden/);
  });

  test('approval mode and row scope changes are logged once each', async () => {
    const m = await model('Region', true);
    await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'region', dataType: 'reference', reference: { modelCode: m, entityCode: 'Region' } }) } });
    const k = { modelCode: m, entityCode: 'Customer' };
    for (const editMode of ['approval', 'approval', 'direct'] as const) {
      expect((await admin.functions.setEditMode.invoke({ input: { ...k, editMode } })).ok).toBe(true);
    }
    for (let i = 0; i < 2; i++) {
      expect((await admin.functions.setScopeAttrs.invoke({ input: { ...k, scopeAttrs: ['region', null, null] } })).ok).toBe(true);
    }
    const log = await (await sqlAdmin()).request().input('m', sql.NVarChar(64), m)
      .query(`SELECT [before], [after] FROM mdm.SecurityLog WHERE modelCode = @m AND entityCode = 'Customer' AND action = 'entity' ORDER BY id`);
    expect(log.recordset.map((x) => ({ before: JSON.parse(x.before), after: JSON.parse(x.after) }))).toEqual([
      { before: { editMode: 'direct' }, after: { editMode: 'approval' } },
      { before: { editMode: 'approval' }, after: { editMode: 'direct' } },
      { before: { scopeAttrs: [null, null, null] }, after: { scopeAttrs: ['region', null, null] } },
    ]);
  });

  test('canSubmit and canApprove follow the role, canWrite stays false for both', async () => {
    const m = await model();
    await grant('req.cap@example.com', 'requestor', { model: m });
    await grant('app.cap@example.com', 'approver', { model: m });
    const cap = async (email: string) => {
      const e = (await (await signInAs(email)).functions.getCatalog.invoke({ input: {} }))?.models.find((x) => x.code === m)?.entities.find((x) => x.code === 'Customer');
      return [e?.canWrite, e?.canSubmit, e?.canApprove];
    };
    expect(await cap('req.cap@example.com')).toEqual([false, true, false]);
    expect(await cap('app.cap@example.com')).toEqual([false, false, true]);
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

  test('marking an attribute sensitive hides existing values and history', async () => {
    const m = await model();
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'note', dataType: 'text', length: 50 }) } });
    await grant('reader@example.com', 'readonly', { model: m });
    const reader = await signInAs('reader@example.com');
    const key = { modelCode: m, entityCode: 'Customer', code: 'C1' };
    expect((await admin.functions.createMember.invoke({ input: { ...key, name: null, values: { note: 'hello' } } })).ok).toBe(true);
    expect((await reader.functions.getMember.invoke({ input: key }))?.values.note).toBe('hello');
    const r = await admin.functions.updateAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', code: 'note', isSensitive: true } });
    expect(r.ok && r.value.isSensitive).toBe(true);
    const member = (await reader.functions.getMember.invoke({ input: key }))!;
    expect(member.values).not.toHaveProperty('note');
    expect(member.masked).toContain('note');
    const history = await reader.functions.getMemberHistory.invoke({ input: key });
    expect(history.length).toBeGreaterThan(0);
    for (const h of history) { expect(h.values).not.toHaveProperty('note'); expect(h.masked).toContain('note'); }
    const log = await (await sqlAdmin()).request().input('m', sql.NVarChar(64), m)
      .query(`SELECT byEmail, [before], [after] FROM mdm.SecurityLog WHERE modelCode = @m AND action = 'fieldAccess'`);
    expect(log.recordset.map((x) => ({ by: x.byEmail, before: JSON.parse(x.before), after: JSON.parse(x.after) }))).toEqual([
      { by: 'admin@example.com', before: { attributeCode: 'note', isSensitive: false }, after: { attributeCode: 'note', isSensitive: true } },
    ]);
  });

  test('a scope attribute cannot be sensitive', async () => {
    const m = await model('Region', true);
    await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
    const ref = (code: string, isSensitive: boolean) => admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer',
      attribute: attr({ code, dataType: 'reference', isSensitive, reference: { modelCode: m, entityCode: 'Region' } }) } });
    expect((await ref('region', false)).ok).toBe(true);
    expect((await ref('partner', true)).ok).toBe(true);
    expect((await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['region', null, null] } })).ok).toBe(true);
    expect(errorsOf(await admin.functions.updateAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', code: 'region', isSensitive: true } })))
      .toEqual(['isSensitive:invalid']);
    expect(errorsOf(await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['region', 'partner', null] } })))
      .toEqual(['scopeAttrs:invalid']);
  });

  test('catalog reports access per attribute', async () => {
    const m = await model();
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'salary', dataType: 'int', isSensitive: true, defaultValue: '42' }) } });
    await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'note', dataType: 'text', length: 50 }) } });
    await grant('reader2@example.com', 'readonly', { model: m });
    await grant('salarysteward@example.com', 'steward', { model: m });
    await (await sqlAdmin()).request().input('m', sql.NVarChar(64), m)
      .query(`INSERT INTO mdm.AttributePermission (attributeId, role, access)
              SELECT a.id, 'steward', 'write' FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId
              JOIN mdm.Model mo ON mo.id = e.modelId WHERE mo.code = @m AND a.code = 'salary'`);
    const access = async (c: TestClient) => Object.fromEntries((await c.functions.getCatalog.invoke({ input: {} }))
      .models.find((x) => x.code === m)!.entities[0].attributes.map((a) => [a.code, a.access]));
    expect(await access(await signInAs('reader2@example.com'))).toEqual({ salary: 'none', note: 'read' });
    expect(await access(await signInAs('salarysteward@example.com'))).toEqual({ salary: 'write', note: 'write' });
    const salaryDefault = async (c: TestClient) => (await c.functions.getCatalog.invoke({ input: {} }))
      .models.find((x) => x.code === m)!.entities[0].attributes.find((a) => a.code === 'salary')!.defaultValue;
    expect(await salaryDefault(await signInAs('reader2@example.com'))).toBeNull();
    expect(await salaryDefault(await signInAs('salarysteward@example.com'))).toBe('42');
  });

  test('owners are validated and logged', async () => {
    const m = await model();
    const set = (c: TestClient, entityCode: string | null, owners: string[]) => c.functions.setOwners.invoke({ input: { modelCode: m, entityCode, owners } });
    expect(errorsOf(await set(admin, null, [' Anna@Contoso.com ', 'bad']))).toEqual(['owners:invalid']);
    expect(errorsOf(await set(admin, null, Array.from({ length: 21 }, (_, i) => `u${i}@example.com`)))).toEqual(['owners:invalid']);
    const r = await set(admin, null, [' Anna@Contoso.com ', 'anna@contoso.com', 'Ben@Contoso.com']);
    expect(r.ok && r.value).toEqual(['anna@contoso.com', 'ben@contoso.com']);
    expect((await set(admin, 'Customer', ['Cara@Contoso.com'])).ok).toBe(true);
    const cat = (await admin.functions.getCatalog.invoke({ input: {} })).models.find((x) => x.code === m)!;
    expect(cat.owners).toEqual(['anna@contoso.com', 'ben@contoso.com']);
    expect(cat.entities[0].owners).toEqual(['cara@contoso.com']);
    await grant('ownersteward@example.com', 'steward', { model: m });
    await expect(set(await signInAs('ownersteward@example.com'), null, [])).rejects.toThrow(/Forbidden/);
    const log = await (await sqlAdmin()).request().input('m', sql.NVarChar(64), m)
      .query(`SELECT entityCode, [before], [after] FROM mdm.SecurityLog WHERE modelCode = @m AND action = 'owners' ORDER BY id`);
    expect(log.recordset.map((x) => [x.entityCode, JSON.parse(x.before), JSON.parse(x.after)])).toEqual([
      [null, [], ['anna@contoso.com', 'ben@contoso.com']],
      ['Customer', [], ['cara@contoso.com']],
    ]);
  });

  test('setOwners over 1000 characters says so', async () => {
    const m = await model();
    const long = Array.from({ length: 20 }, (_, i) => `${'x'.repeat(50)}${i}@example.com`);
    const r = await admin.functions.setOwners.invoke({ input: { modelCode: m, entityCode: null, owners: long } });
    expect(errorsOf(r)).toEqual(['owners:tooLong']);
    expect(!r.ok && r.errors[0].message).toBe('At most 1000 characters in all');
  });

  test('setOwners without entityCode is a validation error', async () => {
    const m = await model();
    const r = await admin.functions.setOwners.invoke({ input: { modelCode: m, owners: [] } as never });
    expect(errorsOf(r)).toEqual(['entityCode:required']);
  });

  test('setOwners model owners still work', async () => {
    const m = await model();
    expect((await admin.functions.setOwners.invoke({ input: { modelCode: m, entityCode: null, owners: ['a@example.com'] } })).ok).toBe(true);
  });

  test('addAttribute sensitive writes a fieldAccess log entry', async () => {
    const m = await model();
    expect((await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer',
      attribute: attr({ code: 'salary', dataType: 'int', displayOrder: 1, isSensitive: true }) } })).ok).toBe(true);
    const log = await (await sqlAdmin()).request().input('m', sql.NVarChar(64), m)
      .query(`SELECT [before], [after] FROM mdm.SecurityLog WHERE modelCode = @m AND action = 'fieldAccess'`);
    expect(log.recordset.map((x) => [JSON.parse(x.before), JSON.parse(x.after)])).toEqual([
      [{ attributeCode: 'salary', isSensitive: false }, { attributeCode: 'salary', isSensitive: true }],
    ]);
  });

  test("catalog lists the caller's own assignments", async () => {
    const m = await model();
    await grant('mine@example.com', 'steward', { model: m, entity: 'Customer', scope1: 'EMEA', grantedBy: 'admin@example.com' });
    await grant('other@example.com', 'readonly', { model: m });
    const cat = await (await signInAs('mine@example.com')).functions.getCatalog.invoke({ input: {} });
    expect(cat.caller.assignments).toEqual([expect.objectContaining({
      userEmail: 'mine@example.com', role: 'steward', modelCode: m, entityCode: 'Customer', scopes: ['EMEA', null, null],
      grantedBy: 'admin@example.com', inherited: false,
    })]);
    expect(typeof cat.caller.assignments[0].id).toBe('string');
    expect(typeof cat.caller.assignments[0].grantedAt).toBe('string');
  });
});

test('new entity tables carry the paging and scope indexes', async () => {
  const m = await model();
  const r = await (await sqlAdmin()).request().query(`SELECT name FROM sys.indexes WHERE object_id = OBJECT_ID('${m}.Customer')`);
  expect(r.recordset.map((x) => x.name)).toEqual(
    expect.arrayContaining(['IX_modifiedAt', 'IX_name', 'IX_scope1', 'IX_scope2', 'IX_scope3']));
});
