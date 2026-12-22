import { beforeAll, describe, expect, test } from 'vitest';
import type { Result } from '@rayfin-app/shared';
import { loadEntity } from '../../functions/src/mdm/catalog.js';
import { publishHierarchyTx } from '../../functions/src/mdm/hierarchy-functions.js';
import { inTx, ok } from '../../functions/src/mdm/member-core.js';
import { lockReleases } from '../../functions/src/mdm/publication.js';
import { publishEntityTx } from '../../functions/src/mdm/publication-functions.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

let admin: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.field}:${e.code}:${e.message}`).join());
  return r.value;
};
const query = async <T>(text: string) => (await (await sqlAdmin()).request().query<T>(text)).recordset;

/** Category (reference entity) and Product (color, price, category), active members in both, hierarchy Cats = Product by category. */
async function fixture(): Promise<string> {
  const m = uniqueCode('PSEN');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: m } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Category', name: 'Category', isReference: true } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Product', name: 'Product', isReference: false } }));
  for (const a of [
    { code: 'color', dataType: 'text', length: 20 },
    { code: 'price', dataType: 'decimal', precision: 18, scale: 3 },
    { code: 'category', dataType: 'reference', reference: { modelCode: m, entityCode: 'Category' } },
  ]) value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Product', attribute: attr(a) } }));
  await query(`INSERT INTO [${m}].[Category] (code, name, status) VALUES ('C1', 'Fruit', 'active');
    INSERT INTO [${m}].[Product] (code, name, status, color, price, category) VALUES
      ('P1', 'Apple', 'active', 'red', 1.5, 'C1'), ('P2', 'Pear', 'active', 'green', 2.125, 'C1')`);
  value(await admin.functions.saveHierarchy.invoke({
    input: { modelCode: m, code: 'Cats', name: 'Cats', leaf: { modelCode: m, entityCode: 'Product' }, steps: [{ attributeCode: 'category' }] },
  }));
  return m;
}
const publish = async (modelCode: string, entityCode = 'Product') => value(await admin.functions.publishEntity.invoke({ input: { modelCode, entityCode } }));
const publishCats = async (modelCode: string) => value(await admin.functions.publishHierarchy.invoke({ input: { modelCode, hierarchyCode: 'Cats' } }));
const lock = async (modelCode: string) => value(await admin.functions.lockModel.invoke({ input: { modelCode } }));
const mark = async (modelCode: string, code: string, isSensitive = true, entityCode = 'Product') =>
  value(await admin.functions.updateAttribute.invoke({ input: { modelCode, entityCode, code, isSensitive } }));
interface Row { releaseNumber: number; code: string; color: string | null; price: number | null }
const rows = (m: string) => query<Row>(`SELECT releaseNumber, code, color, price FROM [pub].[${m}_Product] ORDER BY releaseNumber, code`);
const column = (m: string, name: string) => query<{ type: string; max_length: number; precision: number; scale: number }>(
  `SELECT TYPE_NAME(user_type_id) AS type, max_length, precision, scale FROM sys.columns WHERE object_id = OBJECT_ID('[pub].[${m}_Product]') AND name = '${name}'`);
const lastEntry = async (m: string) => JSON.parse((await query<{ after: string }>(
  `SELECT TOP 1 [after] FROM mdm.SecurityLog WHERE modelCode = '${m}' AND action = 'fieldAccess' ORDER BY id DESC`))[0].after) as unknown;

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
});

describe('marking an attribute sensitive', () => {
  test('every release loses the values', async () => {
    const m = await fixture();
    await publish(m);
    await lock(m);
    value(await admin.functions.commitModel.invoke({ input: { modelCode: m } }));
    await publish(m);
    const before = await rows(m);
    expect(before.map((r) => r.color)).toEqual(['red', 'green', 'red', 'green', 'red', 'green']);
    await mark(m, 'color');
    expect(await rows(m)).toEqual(before.map((r) => ({ ...r, color: null })));
    expect(await column(m, 'color')).toMatchObject([{ type: 'nvarchar', max_length: 40 }]);
    expect(await lastEntry(m)).toEqual({ attributeCode: 'color', isSensitive: true, releasesBlanked: true });
  });

  test('a decimal column keeps its type', async () => {
    const m = await fixture();
    await publish(m);
    await mark(m, 'price');
    expect((await rows(m)).map((r) => [r.color, r.price])).toEqual([['red', null], ['green', null]]);
    expect(await column(m, 'price')).toMatchObject([{ type: 'decimal', precision: 18, scale: 3 }]);
  });

  test('hierarchy releases lose the parents', async () => {
    const m = await fixture();
    await publishCats(m);
    const nodes = () => query(`SELECT entityCode, code, name, parentLevel, parentCode FROM [pub].[${m}_Cats] ORDER BY level DESC, code`);
    const top = { entityCode: 'Category', code: 'C1', name: 'Fruit', parentLevel: null, parentCode: null };
    const [p1, p2] = [{ entityCode: 'Product', code: 'P1', name: 'Apple' }, { entityCode: 'Product', code: 'P2', name: 'Pear' }];
    expect(await nodes()).toEqual([top, { ...p1, parentLevel: 1, parentCode: 'C1' }, { ...p2, parentLevel: 1, parentCode: 'C1' }]);
    await mark(m, 'category');
    expect(await nodes()).toEqual([top, { ...p1, parentLevel: null, parentCode: null }, { ...p2, parentLevel: null, parentCode: null }]);
    expect(await lastEntry(m)).toEqual({ attributeCode: 'category', isSensitive: true, releasesBlanked: true });
  });

  test('nothing published: the log entry says nothing about releases', async () => {
    const m = await fixture();
    await mark(m, 'category');
    expect(await lastEntry(m)).toEqual({ attributeCode: 'category', isSensitive: true });
  });

  test('turning it off again: old releases stay empty, the next one carries the values', async () => {
    const m = await fixture();
    await publish(m);
    await mark(m, 'color');
    await mark(m, 'color', false);
    expect(await lastEntry(m)).toEqual({ attributeCode: 'color', isSensitive: false });
    await publish(m);
    expect((await rows(m)).map((r) => [r.releaseNumber, r.color])).toEqual([[1, null], [1, null], [2, 'red'], [2, 'green']]);
  });

  test("another entity's table is left alone", async () => {
    const x = uniqueCode('X'), own = { modelCode: x, entityCode: 'Y_Z' }, other = { modelCode: `${x}_Y`, entityCode: 'Z' };
    for (const e of [own, other]) {
      value(await admin.functions.createModel.invoke({ input: { code: e.modelCode, name: e.modelCode } }));
      value(await admin.functions.createEntity.invoke({ input: { modelCode: e.modelCode, code: e.entityCode, name: e.entityCode, isReference: false } }));
      value(await admin.functions.addAttribute.invoke({ input: { ...e, attribute: attr({ code: 'color', dataType: 'text', length: 20 }) } }));
      await query(`INSERT INTO [${e.modelCode}].[${e.entityCode}] (code, name, status, color) VALUES ('A1', 'A1', 'active', 'red')`);
    }
    await publish(own.modelCode, own.entityCode);
    await mark(other.modelCode, 'color', true, other.entityCode);
    expect(await query(`SELECT code, color FROM [pub].[${x}_Y_Z]`)).toEqual([{ code: 'A1', color: 'red' }]);
    expect(await lastEntry(other.modelCode)).toEqual({ attributeCode: 'color', isSensitive: true });
  });
});

describe('a publish next to the change', () => {
  test('an entity publish that started earlier does not write the values back', async () => {
    const m = await fixture();
    await publish(m);
    const app = await sqlApp();
    const meta = (await loadEntity(app, m, 'Product'))!;
    await mark(m, 'color');
    const r = value(await inTx(app, (tx) => publishEntityTx(tx, meta, 'a@example.com', null, null)));
    expect((await rows(m)).filter((x) => x.releaseNumber === r.number).map((x) => [x.color, x.price])).toEqual([[null, 1.5], [null, 2.125]]);
  });

  test('a hierarchy publish that started earlier is refused', async () => {
    const m = await fixture();
    await publishCats(m);
    const levels = [{ modelCode: m, entityCode: 'Product', up: 'category', self: null }, { modelCode: m, entityCode: 'Category', up: null, self: null }];
    await mark(m, 'category');
    const r = await inTx(await sqlApp(), (tx) => publishHierarchyTx(tx, { modelCode: m, code: 'Cats', levels }, 'a@example.com', null, null));
    expect(r).toMatchObject({ ok: false, errors: [{ field: 'hierarchyCode', code: 'invalid', message: 'Attribute Product.category is sensitive, so hierarchy Cats cannot be published' }] });
    expect(await query(`SELECT number FROM mdm.HierarchyRelease WHERE modelCode = '${m}'`)).toEqual([{ number: 1 }]);
  });

  test('both at the same time', async () => {
    const m = await fixture();
    await publish(m);
    await Promise.all([publish(m), mark(m, 'color')]);
    const got = await rows(m);
    expect(got.length).toBe(4);
    expect(got.map((r) => r.color)).toEqual([null, null, null, null]);
  });

  test('a hierarchy saved while the change waits for the release lock: refused, nothing changes', async () => {
    const m = await fixture();
    let marking!: Promise<Result<unknown>>;
    value(await inTx(await sqlAdmin(), async (tx) => {
      await lockReleases(tx);
      marking = admin.functions.updateAttribute.invoke({ input: { modelCode: m, entityCode: 'Product', code: 'category', isSensitive: true } });
      // The test login may not look at locks: 2 s is ample for the change to read the hierarchies and reach the lock.
      await new Promise((r) => setTimeout(r, 2000));
      value(await admin.functions.saveHierarchy.invoke({
        input: { modelCode: m, code: 'Late', name: 'Late', leaf: { modelCode: m, entityCode: 'Product' }, steps: [{ attributeCode: 'category' }] },
      }));
      return ok(null);
    }));
    expect(await marking).toMatchObject({ ok: false, errors: [{ field: null, code: 'conflict' }] });
    expect(await query(`SELECT a.isSensitive FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId
      WHERE m.code = '${m}' AND a.code = 'category'`)).toEqual([{ isSensitive: false }]);
  });

  test('a commit at the same time', async () => {
    const m = await fixture();
    await publish(m);
    await lock(m);
    const [c] = await Promise.all([admin.functions.commitModel.invoke({ input: { modelCode: m } }), mark(m, 'color')]);
    value(c);
    expect((await rows(m)).map((r) => r.color)).toEqual([null, null, null, null]);
  });
});
