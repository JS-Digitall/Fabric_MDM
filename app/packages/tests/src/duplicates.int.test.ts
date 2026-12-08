import { beforeAll, describe, expect, test } from 'vitest';
import type { DuplicateRuleDto, FieldError, MemberValue, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;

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
  void create;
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
