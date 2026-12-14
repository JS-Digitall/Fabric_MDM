import { beforeAll, describe, expect, test } from 'vitest';
import type { DuplicateMatch, DuplicateRuleDto, DuplicateRuleField, FieldError, MemberValue, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;
let reader: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));

async function rulesOf(c: TestClient, entityCode = 'Customer'): Promise<DuplicateRuleDto[] | undefined> {
  const cat = await c.functions.getCatalog.invoke({ input: {} });
  return cat.models.find((x) => x.code === m)?.entities.find((e) => e.code === entityCode)?.duplicateRules;
}
async function create(c: TestClient, code: string, name: string, values: Record<string, MemberValue>) {
  const r = await c.functions.createMember.invoke({ input: { modelCode: m, entityCode: 'Customer', code, name, values } });
  if (!r.ok) throw new Error(errorsOf(r).join());
}

beforeAll(async () => {
  m = uniqueCode('dup');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  expect((await admin.functions.createModel.invoke({ input: { code: m, name: 'CRM' } })).ok).toBe(true);
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Region', name: 'Region', isReference: true } });
  for (const e of ['Customer', 'Supplier']) await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } });
  const add = (a: Record<string, unknown>) => admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr(a) } });
  for (const r of [
    await add({ code: 'region', dataType: 'reference', mandatory: true, reference: { modelCode: m, entityCode: 'Region' } }),
    await add({ code: 'city', dataType: 'text', length: 50 }),
    await add({ code: 'vat', dataType: 'text', length: 20, isSensitive: true }),
    await add({ code: 'credit', dataType: 'decimal', precision: 18, scale: 2 }),
  ]) expect(r.ok).toBe(true);
  expect((await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['region', null, null] } })).ok).toBe(true);
  await (await sqlAdmin()).request().query(`INSERT INTO [${m}].[Region] (code, status) VALUES ('R1', 'active'), ('R2', 'active')`);
  await grant('steward.r1@example.com', 'steward', { model: m, scope1: 'R1' });
  await grant('reader@example.com', 'readonly', { model: m });
  steward = await signInAs('steward.r1@example.com');
  reader = await signInAs('reader@example.com');
  await create(admin, 'C1', 'Acme Trading GmbH', { region: 'R1', city: 'Berlin', credit: '100' });
  await create(admin, 'C2', 'Globex, Inc.', { region: 'R1', city: 'Paris' });
  await create(admin, 'C3', 'Initech', { region: 'R2', city: 'Austin' });
  await create(admin, 'C4', 'Umbrella Corp', { region: 'R1', city: 'Rome' });
  expect((await admin.functions.setMemberStatus.invoke({ input: { modelCode: m, entityCode: 'Customer', code: 'C4', expectedVersion: 1, status: 'retired' } })).ok).toBe(true);
  await create(admin, 'C5', 'Hooli', { region: 'R1' });
  expect((await admin.functions.setFieldAccess.invoke({ input: { modelCode: m, entityCode: 'Customer', attributeCode: 'vat', role: 'steward', access: 'read' } })).ok).toBe(true);
  // Sensitive: nobody writes vat by default.
  await (await sqlAdmin()).request().query(`UPDATE [${m}].[Customer] SET vat = CASE code WHEN 'C1' THEN 'DE123' ELSE 'XX9' END WHERE code IN ('C1', 'C5')`);
});

describe('duplicate rules on the catalog', () => {
  test('catalog carries duplicate rules', async () => {
    const db = await sqlAdmin();
    const fields = [{ field: 'name', method: 'exact' }];
    const r = await db.request().input('m', m).input('f', JSON.stringify(fields)).query<{ id: string }>(`
      INSERT INTO mdm.DuplicateRule (entityId, name, fields, updatedBy)
      OUTPUT inserted.id
      SELECT e.id, 'Same name', @f, 'admin@example.com' FROM mdm.Entity e JOIN mdm.Model mo ON mo.id = e.modelId
      WHERE mo.code = @m AND e.code = 'Supplier'`);
    expect(await rulesOf(admin, 'Supplier')).toEqual([{ id: String(r.recordset[0].id), name: 'Same name', fields }]);
    expect(await rulesOf(admin, 'Customer')).toEqual([]);
  });
});

const ref = { modelCode: '', entityCode: 'Customer' };
const save = (c: TestClient, name: string, fields: DuplicateRuleField[], id?: string) =>
  c.functions.saveDuplicateRule.invoke({ input: { ...ref, modelCode: m, id, name, fields } });
const remove = (c: TestClient, id: string) => c.functions.deleteDuplicateRule.invoke({ input: { ...ref, modelCode: m, id } });
const find = (c: TestClient, name: string | null, values: Record<string, MemberValue> = {}, code?: string) =>
  c.functions.findDuplicates.invoke({ input: { ...ref, modelCode: m, code, name, values } });
const codes = (ms: DuplicateMatch[]) => ms.map((x) => x.code);
/** Replaces every Customer rule with `rules`. */
async function setRules(...rules: [string, DuplicateRuleField[]][]) {
  for (const r of (await rulesOf(admin)) ?? []) expect((await remove(admin, r.id)).ok).toBe(true);
  for (const [name, fields] of rules) {
    const r = await save(admin, name, fields);
    if (!r.ok) throw new Error(errorsOf(r).join());
  }
}

describe('duplicate rule Functions', () => {
  test('admin saves, replaces and deletes a rule', async () => {
    await setRules();
    const a = await save(admin, 'Same name', [{ field: 'name', method: 'exact' }]);
    if (!a.ok) throw new Error(errorsOf(a).join());
    expect(a.value).toEqual({ id: expect.any(String), name: 'Same name', fields: [{ field: 'name', method: 'exact' }] });
    expect(await rulesOf(admin)).toEqual([a.value]);
    const b = await save(admin, 'Similar name', [{ field: 'name', method: 'fuzzy' }, { field: 'city', method: 'exact' }], a.value.id);
    expect(b).toEqual({ ok: true, value: { id: a.value.id, name: 'Similar name', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.85 }, { field: 'city', method: 'exact' }] } });
    expect(await rulesOf(admin)).toEqual([b.ok && b.value]);
    expect(await remove(admin, a.value.id)).toEqual({ ok: true, value: null });
    expect(await rulesOf(admin)).toEqual([]);
    expect(errorsOf(await remove(admin, a.value.id))).toEqual(['null:invalid']);
  });

  test('steward cannot save a rule', async () => {
    await expect(save(steward, 'Mine', [{ field: 'name', method: 'exact' }])).rejects.toThrow(/Forbidden/);
  });

  test('invalid rule is refused with field errors', async () => {
    await setRules(['Same name', [{ field: 'name', method: 'exact' }]]);
    expect(errorsOf(await save(admin, 'Credit', [{ field: 'credit', method: 'fuzzy' }]))).toEqual(['fields.0:invalid']);
    expect(errorsOf(await save(admin, 'same NAME', [{ field: 'city', method: 'exact' }]))).toEqual(['name:duplicate']);
  });

  test('eleventh rule is refused', async () => {
    await setRules(...Array.from({ length: 10 }, (_, i): [string, DuplicateRuleField[]] => [`R${i}`, [{ field: 'name', method: 'exact' }]]));
    expect(errorsOf(await save(admin, 'R10', [{ field: 'name', method: 'exact' }]))).toEqual(['null:invalid']);
  });

  test('exact rule finds case-different name', async () => {
    await setRules(['Same name', [{ field: 'name', method: 'exact' }]]);
    expect(await find(admin, '  ACME trading gmbh ')).toEqual({ truncated: false, matches: [
      { code: 'C1', name: 'Acme Trading GmbH', status: 'draft', score: 1, rules: ['Same name'] }] });
  });

  test('normalized rule finds punctuation-different name', async () => {
    await setRules(['Same name', [{ field: 'name', method: 'normalized' }]]);
    expect(codes((await find(admin, 'GLOBEX inc')).matches)).toEqual(['C2']);
  });

  test('fuzzy rule finds a typo', async () => {
    await setRules(['Similar name', [{ field: 'name', method: 'fuzzy' }]]);
    const r = await find(admin, 'Acme Tradng GmbH');
    expect(r.matches).toEqual([{ code: 'C1', name: 'Acme Trading GmbH', status: 'draft', score: 16 / 17, rules: ['Similar name'] }]);
  });

  test('exact decimal values match across formatting', async () => {
    await setRules(['Same credit', [{ field: 'credit', method: 'exact' }]]);
    expect(codes((await find(admin, null, { credit: '100.0' })).matches)).toEqual(['C1']);
  });

  test('prefiltered and full-scan paths agree', async () => {
    await setRules(['City', [{ field: 'city', method: 'exact' }]]);
    const prefiltered = await find(admin, 'X', { city: 'berlin' });
    await setRules(['City', [{ field: 'city', method: 'exact' }]], ['Similar name', [{ field: 'name', method: 'fuzzy' }]]);
    expect(await find(admin, 'X', { city: 'berlin' })).toEqual(prefiltered);
    expect(codes(prefiltered.matches)).toEqual(['C1']);
  });

  test('prefilter with several candidates returns only rows matching one of them', async () => {
    await setRules(['City', [{ field: 'city', method: 'exact' }]]);
    const r = await admin.functions.previewImport.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [
      { code: 'P1', name: 'x', values: { region: 'R1', city: 'berlin' } },
      { code: 'P2', name: 'x', values: { region: 'R1', city: 'PARIS' } },
      { code: 'P3', name: 'x', values: { region: 'R1', city: 'Nowhere' } },
    ] } });
    if (!r.ok) throw new Error(errorsOf(r).join());
    expect(r.value.map((x) => ('duplicates' in x ? x.duplicates : null))).toEqual([['C1'], ['C2'], null]);
  });

  test('own code and retired members are not returned', async () => {
    await setRules(['Same name', [{ field: 'name', method: 'exact' }]]);
    expect((await find(admin, 'Acme Trading GmbH', {}, 'c1')).matches).toEqual([]);
    expect((await find(admin, 'Umbrella Corp')).matches).toEqual([]);
  });

  test('out-of-scope member is not returned', async () => {
    await setRules(['Same name', [{ field: 'name', method: 'exact' }]]);
    expect(codes((await find(admin, 'Initech')).matches)).toEqual(['C3']);
    expect((await find(steward, 'Initech')).matches).toEqual([]);
  });

  test("rule on a field the caller can't read is skipped", async () => {
    await setRules(['Same VAT', [{ field: 'vat', method: 'exact' }]]);
    expect(codes((await find(steward, null, { vat: 'xx9' })).matches)).toEqual(['C5']);
    expect((await find(reader, null, { vat: 'xx9' })).matches).toEqual([]);
  });

  test('blank candidate values match nothing', async () => {
    await setRules(['City', [{ field: 'city', method: 'exact' }]]);
    expect((await find(admin, 'Hooli', { city: '  ' })).matches).toEqual([]);
    expect((await find(admin, 'Hooli')).matches).toEqual([]);
  });

  test('stored value with a non-breaking space still matches exact', async () => {
    await setRules(['City', [{ field: 'city', method: 'exact' }]]);
    const db = await sqlAdmin();
    await db.request().query(`UPDATE [${m}].[Customer] SET city = N'Austin' + NCHAR(160) WHERE code = 'C3'`);
    try {
      expect(codes((await find(admin, null, { city: 'austin' })).matches)).toEqual(['C3']);
    } finally {
      await db.request().query(`UPDATE [${m}].[Customer] SET city = N'Austin' WHERE code = 'C3'`);
    }
  });
});

describe('import preview duplicates', () => {
  test('import preview flags rows that match existing members', async () => {
    await setRules(['Same name', [{ field: 'name', method: 'normalized' }]]);
    const r = await admin.functions.previewImport.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [
      { code: 'N1', name: 'ACME trading GmbH.', values: { region: 'R1' } },
      { code: 'N2', name: 'Other', values: { region: 'R1' } },
      { code: 'C1', values: { city: 'Munich' } },
    ] } });
    if (!r.ok) throw new Error(errorsOf(r).join());
    const [n1, n2, c1] = r.value;
    expect(n1).toMatchObject({ code: 'N1', action: 'create', duplicates: ['C1'] });
    expect(n2.action).toBe('create');
    expect(n2).not.toHaveProperty('duplicates');
    expect(c1.action).toBe('update');
    expect(c1).not.toHaveProperty('duplicates');
  });

  test('import preview checks the read scope, not only the write scope', async () => {
    await setRules(['Same name', [{ field: 'name', method: 'normalized' }]]);
    await grant('wide@example.com', 'readonly', { model: m });
    await grant('wide@example.com', 'steward', { model: m, scope1: 'R1' });
    const wide = await signInAs('wide@example.com');
    const r = await wide.functions.previewImport.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [
      { code: 'N3', name: 'INITECH', values: { region: 'R1' } },
    ] } });
    if (!r.ok) throw new Error(errorsOf(r).join());
    expect(r.value[0]).toMatchObject({ code: 'N3', action: 'create', duplicates: ['C3'] });
  });
});