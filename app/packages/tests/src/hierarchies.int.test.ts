import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let other: string;
let admin: TestClient;
let modelAdmin: TestClient;
let steward: TestClient;

const attr = (code: string, ref: { modelCode: string; entityCode: string } | null = null) => ({
  code, name: code, dataType: ref ? 'reference' : 'text', mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: ref,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
};
const save = (c: TestClient, code: string, steps: string[], x: Record<string, unknown> = {}) => c.functions.saveHierarchy.invoke({
  input: { modelCode: m, code, name: `H ${code}`, leaf: { modelCode: m, entityCode: 'Product' }, steps: steps.map((attributeCode) => ({ attributeCode })), ...x },
});
const listed = async (c: TestClient) => (await c.functions.getCatalog.invoke({ input: {} })).models.find((x) => x.code === m)?.hierarchies.map((h) => h.code);
const retire = (entityCode: string, code: string, retired = true) =>
  modelAdmin.functions.updateAttribute.invoke({ input: { modelCode: m, entityCode, code, retired } });

beforeAll(async () => {
  m = uniqueCode('hie');
  other = uniqueCode('hio');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  for (const model of [m, other]) value(await admin.functions.createModel.invoke({ input: { code: model, name: model } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: other, code: 'Group', name: 'Group', isReference: true } }));
  for (const e of ['Category', 'Product']) value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Category', attribute: attr('parent', { modelCode: m, entityCode: 'Category' }) } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Category', attribute: attr('grp', { modelCode: other, entityCode: 'Group' }) } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Product', attribute: attr('category', { modelCode: m, entityCode: 'Category' }) } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Product', attribute: attr('note') } }));
  await grant('hadmin@example.com', 'administrator', { model: m });
  await grant('hsteward@example.com', 'steward', { model: m });
  await grant('hreader@example.com', 'readonly', { model: m, entity: 'Product' });
  modelAdmin = await signInAs('hadmin@example.com');
  steward = await signInAs('hsteward@example.com');
});

describe('save, list, replace, delete', () => {
  test('a model administrator manages a hierarchy, and each change is logged', async () => {
    const h = value(await save(modelAdmin, 'ByCat', ['category'], { description: 'Products by category' }));
    expect(h).toMatchObject({ code: 'ByCat', name: 'H ByCat', description: 'Products by category', leaf: { modelCode: m, entityCode: 'Product' },
      steps: [{ attributeCode: 'category' }], updatedBy: 'hadmin@example.com' });
    expect(await listed(modelAdmin)).toEqual(['ByCat']);
    expect(await listed(steward)).toEqual(['ByCat']);

    const replaced = value(await save(modelAdmin, 'bycat', ['category', 'parent'], { name: 'Category tree' }));
    expect(replaced).toMatchObject({ code: 'ByCat', name: 'Category tree', description: null, steps: [{ attributeCode: 'category' }, { attributeCode: 'parent' }] });
    const cat = (await modelAdmin.functions.getCatalog.invoke({ input: {} })).models.find((x) => x.code === m)!;
    expect(cat.hierarchies).toHaveLength(1);
    expect(cat.hierarchies[0].name).toBe('Category tree');

    value(await modelAdmin.functions.deleteHierarchy.invoke({ input: { modelCode: m, code: 'ByCat' } }));
    expect(await listed(modelAdmin)).toEqual([]);
    expect(errorsOf(await modelAdmin.functions.deleteHierarchy.invoke({ input: { modelCode: m, code: 'ByCat' } }))).toEqual(['code:invalid']);

    const log = await (await sqlAdmin()).request().input('m', m)
      .query<{ before: string; after: string }>("SELECT [before], [after] FROM mdm.SecurityLog WHERE action = 'hierarchy' AND modelCode = @m ORDER BY id");
    expect(log.recordset.map((r) => [JSON.parse(r.before)?.name ?? null, JSON.parse(r.after)?.name ?? null])).toEqual([
      [null, 'H ByCat'], ['H ByCat', 'Category tree'], ['Category tree', null],
    ]);
  });

  test('a steward is forbidden to save or delete', async () => {
    await expect(save(steward, 'Nope', ['category'])).rejects.toThrow(/forbidden/i);
    await expect(steward.functions.deleteHierarchy.invoke({ input: { modelCode: m, code: 'Nope' } })).rejects.toThrow(/forbidden/i);
  });
});

describe('definition checks', () => {
  test('a bad chain returns the field errors of the definition check', async () => {
    expect(errorsOf(await save(modelAdmin, 'Bad', ['note']))).toEqual(['steps:invalid']);
    expect(errorsOf(await save(modelAdmin, 'Bad', ['category', 'parent', 'grp']))).toEqual(['steps:invalid']);
    expect(errorsOf(await save(modelAdmin, 'Bad', []))).toEqual(['steps:invalid']);
    expect(errorsOf(await save(modelAdmin, 'Bad', ['category'], { leaf: { modelCode: m, entityCode: 'Nope' } }))).toEqual(['leaf:invalid']);
    expect(errorsOf(await save(modelAdmin, 'Bad', ['category'], { leaf: { modelCode: other, entityCode: 'Group' } }))).toEqual(['leaf:invalid']);
    expect(errorsOf(await save(modelAdmin, 'bad code', ['category'], { name: ' ' }))).toEqual(['code:invalid', 'name:required']);
    expect(await listed(modelAdmin)).toEqual([]);
  });

  test('a hierarchy code may not equal an entity code, nor an entity take a hierarchy code', async () => {
    expect(errorsOf(await save(modelAdmin, 'product', ['category']))).toEqual(['code:duplicate']);
    value(await save(modelAdmin, 'Tree', ['category']));
    expect(errorsOf(await modelAdmin.functions.createEntity.invoke({ input: { modelCode: m, code: 'TREE', name: 'Tree', isReference: false } }))).toEqual(['code:duplicate']);
    value(await modelAdmin.functions.deleteHierarchy.invoke({ input: { modelCode: m, code: 'Tree' } }));
  });

  test('a hierarchy crossing into a model the administrator cannot read is refused', async () => {
    await expect(save(modelAdmin, 'Groups', ['category', 'grp'])).rejects.toThrow(/forbidden/i);
    expect(await listed(modelAdmin)).toEqual([]);
    // The global administrator reads both models.
    value(await save(admin, 'Groups', ['category', 'grp']));
    expect(await listed(admin)).toEqual(['Groups']);
    // Not readable by the model administrator: absent from the catalog.
    expect(await listed(modelAdmin)).toEqual([]);
    value(await admin.functions.deleteHierarchy.invoke({ input: { modelCode: m, code: 'Groups' } }));
  });

  test('publishing a hierarchy crossing into a model the administrator cannot read is refused, and nothing is written', async () => {
    value(await save(admin, 'Groups', ['category', 'grp']));
    await expect(modelAdmin.functions.publishHierarchy.invoke({ input: { modelCode: m, hierarchyCode: 'Groups' } })).rejects.toThrow(/forbidden/i);
    const n = (await (await sqlAdmin()).request().input('m', m)
      .query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.HierarchyRelease WHERE modelCode = @m AND hierarchyCode = 'Groups'`)).recordset[0].n;
    expect(n).toBe(0);
    value(await admin.functions.deleteHierarchy.invoke({ input: { modelCode: m, code: 'Groups' } }));
  });
});

describe('visibility and guards', () => {
  test('retiring an attribute a hierarchy uses is refused naming it, and works once the hierarchy is gone', async () => {
    value(await save(modelAdmin, 'Cats', ['category', 'parent']));
    for (const [entity, code] of [['Product', 'category'], ['Category', 'parent']]) {
      const r = await retire(entity, code);
      expect(errorsOf(r)).toEqual(['retired:invalid']);
      expect(!r.ok && r.errors[0].message).toContain('Cats');
    }
    value(await modelAdmin.functions.deleteHierarchy.invoke({ input: { modelCode: m, code: 'Cats' } }));
    value(await retire('Product', 'category'));
    value(await retire('Product', 'category', false));
  });

  test('a reader without read on a level does not see the hierarchy', async () => {
    value(await save(modelAdmin, 'Visible', ['category']));
    const reader = await signInAs('hreader@example.com');
    const cat = (await reader.functions.getCatalog.invoke({ input: {} })).models.find((x) => x.code === m)!;
    expect(cat.entities.map((e) => e.code)).toEqual(['Product']);
    expect(cat.hierarchies).toEqual([]);
    expect(await listed(steward)).toEqual(['Visible']);
    value(await modelAdmin.functions.deleteHierarchy.invoke({ input: { modelCode: m, code: 'Visible' } }));
  });
});
