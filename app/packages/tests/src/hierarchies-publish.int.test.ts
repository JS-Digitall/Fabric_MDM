import { beforeAll, describe, expect, test } from 'vitest';
import type { HierarchyReleaseDto, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;

const attr = (code: string, entityCode: string, isSensitive = false) => ({
  code, name: code, dataType: 'reference', mandatory: false, defaultValue: null, displayWidth: null, description: null,
  reference: { modelCode: m, entityCode }, isSensitive,
}) as never;
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.field}:${e.code}`).join());
  return r.value;
};
const save = (modelCode: string, code: string, leaf: string, steps: string[]) => admin.functions.saveHierarchy.invoke({
  input: { modelCode, code, name: code, leaf: { modelCode, entityCode: leaf }, steps: steps.map((attributeCode) => ({ attributeCode })) },
});
const publish = (c: TestClient, hierarchyCode: string, note?: string, modelCode = m) =>
  c.functions.publishHierarchy.invoke({ input: { modelCode, hierarchyCode, ...(note ? { note } : {}) } });
const rows = async (table: string, release: number) => (await (await sqlAdmin()).request()
  .query<Record<string, unknown>>(`SELECT * FROM [pub].[${table}] WHERE releaseNumber = ${release} ORDER BY level DESC, code`)).recordset;
const count = async (sqlText: string) => (await (await sqlAdmin()).request().input('m', m).query<{ n: number }>(sqlText)).recordset[0].n;

beforeAll(async () => {
  m = uniqueCode('hpub');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: m } }));
  for (const [e, isReference] of [['Category', true], ['Product', false]] as const) {
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference } }));
  }
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Category', attribute: attr('parent', 'Category') } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Product', attribute: attr('category', 'Category') } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Product', attribute: attr('secretGroup', 'Category', true) } }));
  await (await sqlAdmin()).request().query(`
    INSERT INTO [${m}].[Category] (code, name, status, parent) VALUES
      ('ROOT', 'Root', 'active', NULL), ('A', 'A', 'draft', 'ROOT'), ('RET', 'Retired', 'retired', 'ROOT'),
      ('L1', 'Loop 1', 'active', 'L2'), ('L2', 'Loop 2', 'active', 'L1');
    INSERT INTO [${m}].[Product] (code, name, status, category) VALUES
      ('P1', 'P1', 'active', 'A'), ('PX', 'Retired', 'retired', 'A'), ('PL', 'In loop', 'active', 'L1'), ('PR', NULL, 'active', 'RET');`);
  value(await save(m, 'Cats', 'Product', ['category', 'parent']));
  value(await save(m, 'Secret', 'Product', ['secretGroup']));
  await grant('hpsteward@example.com', 'steward', { model: m });
  steward = await signInAs('hpsteward@example.com');
});

describe('publishHierarchy', () => {
  test('releases 1 and 2 hold active members only, each with its parent; loop members have no parent', async () => {
    const r1 = value(await publish(admin, 'cats', 'first'));
    expect(r1).toMatchObject({ modelCode: m, hierarchyCode: 'Cats', number: 1, publishedBy: 'admin@example.com', nodeCount: 6, note: 'first' });
    const got = await rows(`${m}_Cats`, 1);
    expect(got.map((x) => [x.level, x.entityCode, x.code, x.name, x.parentLevel, x.parentCode])).toEqual([
      [1, 'Category', 'L1', 'Loop 1', null, null],
      [1, 'Category', 'L2', 'Loop 2', null, null],
      [1, 'Category', 'ROOT', 'Root', null, null],
      [0, 'Product', 'P1', 'P1', null, null],
      [0, 'Product', 'PL', 'In loop', 1, 'L1'],
      [0, 'Product', 'PR', null, null, null],
    ]);
    expect(got.every((x) => x.modelCode === m)).toBe(true);
    expect((got[0].publishedAt as Date).toISOString()).toBe(r1.publishedAt);

    await (await sqlAdmin()).request().query(`UPDATE [${m}].[Product] SET status = 'retired' WHERE code = 'PL'`);
    const r2 = value(await publish(admin, 'Cats'));
    expect(r2).toMatchObject({ number: 2, nodeCount: 5, note: null });
    expect((await rows(`${m}_Cats`, 2)).map((x) => x.code)).toEqual(['L1', 'L2', 'ROOT', 'P1', 'PR']);
    expect((await rows(`${m}_Cats`, 1)).length).toBe(6);

    // Browsing keeps every member that is not retired: the draft A is there, P1 below it.
    const read = await admin.functions.readHierarchy.invoke({ input: { modelCode: m, hierarchyCode: 'Cats', pageSize: 500 } });
    expect(read.rows.filter((x) => x.code === 'A' || x.code === 'P1').map((x) => [x.code, x.parentCode])).toEqual([['A', 'ROOT'], ['P1', 'A']]);
  });

  test('the table has the release columns and key', async () => {
    const db = await sqlAdmin();
    const cols = (await db.request().query<{ name: string; nullable: boolean }>(
      `SELECT name, is_nullable AS nullable FROM sys.columns WHERE object_id = OBJECT_ID('[pub].[${m}_Cats]') ORDER BY column_id`)).recordset;
    expect(cols.map((c) => `${c.name}${c.nullable ? '?' : ''}`))
      .toEqual(['releaseNumber', 'publishedAt', 'level', 'modelCode', 'entityCode', 'code', 'name?', 'parentLevel?', 'parentCode?']);
    const key = (await db.request().query<{ name: string }>(`SELECT c.name FROM sys.index_columns ic
      JOIN sys.indexes i ON i.object_id = ic.object_id AND i.index_id = ic.index_id AND i.is_primary_key = 1
      JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE ic.object_id = OBJECT_ID('[pub].[${m}_Cats]') ORDER BY ic.key_ordinal`)).recordset.map((c) => c.name);
    expect(key).toEqual(['releaseNumber', 'level', 'code']);
  });

  test('one hierarchy.published outbox event per publish', async () => {
    const events = (await (await sqlAdmin()).request().input('m', m).query<Record<string, unknown>>(
      `SELECT entityCode, memberCode, version, actorEmail FROM mdm.Outbox WHERE modelCode = @m AND kind = 'hierarchy.published' ORDER BY version`)).recordset;
    expect(events).toEqual([1, 2].map((version) => ({ entityCode: 'Product', memberCode: 'Cats', version, actorEmail: 'admin@example.com' })));
  });

  test('listHierarchyReleases: newest first', async () => {
    const list: HierarchyReleaseDto[] = await admin.functions.listHierarchyReleases.invoke({ input: { modelCode: m, hierarchyCode: 'Cats' } });
    expect(list.map((r) => [r.number, r.nodeCount, r.note])).toEqual([[2, 5, null], [1, 6, 'first']]);
  });

  test('a sensitive step attribute is refused, naming it', async () => {
    const r = await publish(admin, 'Secret');
    expect(r).toMatchObject({ ok: false, errors: [{ code: 'invalid', params: { entity: 'Product', attribute: 'secretGroup' } }] });
    expect(await count(`SELECT COUNT(*) AS n FROM mdm.HierarchyRelease WHERE modelCode = @m AND hierarchyCode = 'Secret'`)).toBe(0);
  });

  test('an unknown hierarchy is a field error', async () => {
    expect(await publish(admin, 'Nope')).toMatchObject({ ok: false, errors: [{ field: 'hierarchyCode', code: 'invalid' }] });
  });

  test('a non-administrator is refused and nothing is written', async () => {
    const before = await count('SELECT COUNT(*) AS n FROM mdm.HierarchyRelease WHERE modelCode = @m');
    await expect(publish(steward, 'Cats')).rejects.toThrow(/Forbidden/);
    await expect(steward.functions.listHierarchyReleases.invoke({ input: { modelCode: m, hierarchyCode: 'Cats' } })).rejects.toThrow(/Forbidden/);
    expect(await count('SELECT COUNT(*) AS n FROM mdm.HierarchyRelease WHERE modelCode = @m')).toBe(before);
  });
});

describe('publication table names', () => {
  test('an entity publish onto an existing hierarchy table is a conflict', async () => {
    value(await save(m, 'Grp_Tree', 'Product', ['category']));
    value(await publish(admin, 'Grp_Tree'));
    const m2 = `${m}_Grp`;
    value(await admin.functions.createModel.invoke({ input: { code: m2, name: m2 } }));
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m2, code: 'Tree', name: 'Tree', isReference: false } }));
    const r = await admin.functions.publishEntity.invoke({ input: { modelCode: m2, entityCode: 'Tree' } });
    expect(r).toMatchObject({ ok: false, errors: [{ field: 'entityCode', code: 'conflict' }] });
  });

  test('a hierarchy publish onto an existing entity or hierarchy table is a conflict', async () => {
    const m3 = `${m}_Ent`;
    value(await admin.functions.createModel.invoke({ input: { code: m3, name: m3 } }));
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m3, code: 'Tree', name: 'Tree', isReference: false } }));
    value(await admin.functions.publishEntity.invoke({ input: { modelCode: m3, entityCode: 'Tree' } }));
    value(await save(m, 'Ent_Tree', 'Product', ['category']));
    const before = await count('SELECT COUNT(*) AS n FROM mdm.HierarchyRelease WHERE modelCode = @m');
    expect(await publish(admin, 'Ent_Tree')).toMatchObject({ ok: false, errors: [{ field: 'hierarchyCode', code: 'conflict' }] });
    expect(await count('SELECT COUNT(*) AS n FROM mdm.HierarchyRelease WHERE modelCode = @m')).toBe(before);
    // Another model's hierarchy onto pub.<m>_Hh_Two, which hierarchy Hh_Two of model m already holds.
    value(await save(m, 'Hh_Two', 'Product', ['category']));
    value(await publish(admin, 'Hh_Two'));
    const m4 = `${m}_Hh`;
    value(await admin.functions.createModel.invoke({ input: { code: m4, name: m4 } }));
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m4, code: 'Leaf', name: 'Leaf', isReference: false } }));
    value(await admin.functions.addAttribute.invoke({ input: { modelCode: m4, entityCode: 'Leaf', attribute: attr('category', 'Category') } }));
    value(await save(m4, 'Two', 'Leaf', ['category']));
    expect(await publish(admin, 'Two', undefined, m4)).toMatchObject({ ok: false, errors: [{ field: 'hierarchyCode', code: 'conflict' }] });
    expect(await count(`SELECT COUNT(*) AS n FROM mdm.HierarchyRelease WHERE modelCode = '${m4}'`)).toBe(0);
  });
});
