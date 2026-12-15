import { beforeAll, describe, expect, test } from 'vitest';
import type { ReleaseDto, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.field}:${e.code}`).join());
  return r.value;
};
const publish = async (c: TestClient, entityCode = 'Item', note?: string) =>
  value(await c.functions.publishEntity.invoke({ input: { modelCode: m, entityCode, ...(note ? { note } : {}) } }));
const rows = async (release: number) => (await (await sqlAdmin()).request()
  .query<Record<string, unknown>>(`SELECT * FROM [pub].[${m}_Item] WHERE releaseNumber = ${release} ORDER BY code`)).recordset;
const releaseCount = async () => (await (await sqlAdmin()).request().input('m', m)
  .query<{ n: number }>('SELECT COUNT(*) AS n FROM mdm.Release WHERE modelCode = @m')).recordset[0].n;

beforeAll(async () => {
  m = uniqueCode('PUB');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: 'Publication' } }));
  for (const e of ['Item', 'Empty']) value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } }));
  for (const a of [
    { code: 'color', dataType: 'text', length: 20 },
    { code: 'vat', dataType: 'text', length: 20, isSensitive: true },
    { code: 'weight', dataType: 'decimal', precision: 18, scale: 3 },
  ]) value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Item', attribute: attr(a) } }));
  await (await sqlAdmin()).request().query(`INSERT INTO [${m}].[Item] (code, name, status, color, vat, weight) VALUES
    ('A1', 'Apple', 'active', 'red', 'V1', 1.5), ('A2', 'Pear', 'active', 'green', 'V2', NULL),
    ('D1', 'Draft', 'draft', 'blue', NULL, NULL), ('R1', 'Gone', 'retired', 'grey', NULL, NULL)`);
  await grant('steward.pub@example.com', 'steward', { model: m });
  steward = await signInAs('steward.pub@example.com');
});

describe('publishEntity', () => {
  test('release 1 holds the active members only', async () => {
    const r = await publish(admin, 'Item', 'first');
    expect(r).toMatchObject({ number: 1, memberCount: 2, note: 'first', publishedBy: 'admin@example.com', table: `pub.${m}_Item` });
    const got = await rows(1);
    expect(got.map((x) => [x.code, x.name, x.color, Number(x.weight ?? NaN)])).toEqual([['A1', 'Apple', 'red', 1.5], ['A2', 'Pear', 'green', NaN]]);
    expect((got[0].publishedAt as Date).toISOString()).toBe(r.publishedAt);
    expect(got[0].version).toBe(1);
  });

  test('each member carries its validationStatus, not its issues', async () => {
    const got = await rows(1);
    expect(got.map((x) => [x.code, x.validationStatus])).toEqual([['A1', 'notValidated'], ['A2', 'notValidated']]);
    expect('validationIssues' in got[0]).toBe(false);
  });

  test('sensitive attributes get no column', async () => {
    const cols = (await (await sqlAdmin()).request().query<{ name: string }>(
      `SELECT name FROM sys.columns WHERE object_id = OBJECT_ID('[pub].[${m}_Item]') ORDER BY column_id`)).recordset.map((c) => c.name);
    expect(cols).toEqual(['releaseNumber', 'publishedAt', 'code', 'name', 'version', 'modifiedAt', 'validationStatus', 'color', 'weight']);
  });

  test('an attribute added later becomes a column; older releases read NULL', async () => {
    value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Item', attribute: attr({ code: 'size', dataType: 'int' }) } }));
    await (await sqlAdmin()).request().query(`UPDATE [${m}].[Item] SET size = 7`);
    expect((await publish(admin)).number).toBe(2);
    expect((await rows(1)).map((x) => x.size)).toEqual([null, null]);
    expect((await rows(2)).map((x) => x.size)).toEqual([7, 7]);
  });

  test('an attribute turned sensitive is published as NULL', async () => {
    value(await admin.functions.updateAttribute.invoke({ input: { modelCode: m, entityCode: 'Item', code: 'color', isSensitive: true } }));
    expect((await publish(admin)).number).toBe(3);
    expect((await rows(3)).map((x) => x.color)).toEqual([null, null]);
  });

  test('concurrent publishes get distinct numbers', async () => {
    const [a, b] = await Promise.all([publish(admin), publish(admin)]);
    expect([a.number, b.number].sort()).toEqual([4, 5]);
    expect((await rows(4)).length + (await rows(5)).length).toBe(4);
  });

  test('an empty entity publishes zero members', async () => {
    expect(await publish(admin, 'Empty')).toMatchObject({ number: 1, memberCount: 0, table: `pub.${m}_Empty` });
  });

  test('publication column names cannot be attribute codes', async () => {
    for (const code of ['releaseNumber', 'PublishedAt']) {
      const r = await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Item', attribute: attr({ code, dataType: 'int' }) } });
      expect(r).toMatchObject({ ok: false, errors: [{ field: 'code', code: 'invalid' }] });
    }
  });

  test('a second entity mapping to the same table is refused', async () => {
    const m2 = `${m}_Col`;
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Col_Item', name: 'Col', isReference: false } }));
    value(await admin.functions.createModel.invoke({ input: { code: m2, name: 'Clash' } }));
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m2, code: 'Item', name: 'Item', isReference: false } }));
    expect((await publish(admin, 'Col_Item')).table).toBe(`pub.${m}_Col_Item`);
    const before = await releaseCount();
    const r = await admin.functions.publishEntity.invoke({ input: { modelCode: m2, entityCode: 'Item' } });
    expect(r).toMatchObject({ ok: false, errors: [{ field: 'entityCode', code: 'conflict' }] });
    expect(await releaseCount()).toBe(before);
    const n = (await (await sqlAdmin()).request().input('m', m2)
      .query<{ n: number }>('SELECT COUNT(*) AS n FROM mdm.Release WHERE modelCode = @m')).recordset[0].n;
    expect(n).toBe(0);
  });

  test('a steward is refused and nothing is written', async () => {
    const before = await releaseCount();
    await expect(steward.functions.publishEntity.invoke({ input: { modelCode: m, entityCode: 'Item' } })).rejects.toThrow();
    expect(await releaseCount()).toBe(before);
  });
});

describe('listReleases', () => {
  test('newest first, readable by a steward', async () => {
    const list: ReleaseDto[] = await steward.functions.listReleases.invoke({ input: { modelCode: m, entityCode: 'Item' } });
    expect(list.map((r) => r.number)).toEqual([5, 4, 3, 2, 1]);
    expect(list[4]).toMatchObject({ memberCount: 2, note: 'first', table: `pub.${m}_Item` });
  });
});

describe('publication after an attribute change', () => {
  test('publishing after widening an attribute carries the longer value', async () => {
    const ref = { modelCode: m, entityCode: 'Wide' };
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Wide', name: 'Wide', isReference: false } }));
    value(await admin.functions.addAttribute.invoke({ input: { ...ref, attribute: attr({ code: 'label', dataType: 'text', length: 5 }) } }));
    value(await admin.functions.createMember.invoke({ input: { ...ref, code: 'W1', values: { label: 'short' } } }));
    value(await admin.functions.setMemberStatus.invoke({ input: { ...ref, code: 'W1', expectedVersion: 1, status: 'active' } }));
    await publish(admin, 'Wide');
    value(await admin.functions.updateAttribute.invoke({ input: { ...ref, code: 'label', length: 20 } as never }));
    value(await admin.functions.updateMember.invoke({ input: { ...ref, code: 'W1', expectedVersion: 2, values: { label: 'x'.repeat(20) } } }));
    const r = await publish(admin, 'Wide');
    const pub = (await (await sqlAdmin()).request().query<{ label: string }>(`SELECT label FROM [pub].[${m}_Wide] WHERE releaseNumber = ${r.number}`)).recordset;
    expect(pub).toEqual([{ label: 'x'.repeat(20) }]);
  });

  test('widening leaves alone a release table of another entity with the same table name', async () => {
    const own = { modelCode: m, entityCode: 'Twin_Pair' }, other = { modelCode: `${m}_Twin`, entityCode: 'Pair' };
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Twin_Pair', name: 'Twin', isReference: false } }));
    value(await admin.functions.addAttribute.invoke({ input: { ...own, attribute: attr({ code: 'tag', dataType: 'text', length: 5 }) } }));
    await publish(admin, 'Twin_Pair');
    value(await admin.functions.createModel.invoke({ input: { code: other.modelCode, name: 'Twin' } }));
    value(await admin.functions.createEntity.invoke({ input: { modelCode: other.modelCode, code: 'Pair', name: 'Pair', isReference: false } }));
    value(await admin.functions.addAttribute.invoke({ input: { ...other, attribute: attr({ code: 'tag', dataType: 'text', length: 5 }) } }));
    value(await admin.functions.updateAttribute.invoke({ input: { ...other, code: 'tag', length: 30 } as never }));
    const col = (await (await sqlAdmin()).request().query<{ n: number }>(
      `SELECT max_length AS n FROM sys.columns WHERE object_id = OBJECT_ID('[pub].[${m}_Twin_Pair]') AND name = 'tag'`)).recordset;
    expect(col).toEqual([{ n: 10 }]);
  });
});

describe('publication table from before validation status', () => {
  test('an existing table gains the column; older releases read NULL', async () => {
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Legacy', name: 'Legacy', isReference: false } }));
    const db = await sqlAdmin();
    await db.request().query(`INSERT INTO [${m}].[Legacy] (code, name, status, validationStatus) VALUES ('L1', 'One', 'active', 'warnings')`);
    await publish(admin, 'Legacy');
    await db.request().query(`ALTER TABLE [pub].[${m}_Legacy] DROP COLUMN validationStatus`);
    const r = await publish(admin, 'Legacy');
    const got = (await db.request().query<{ releaseNumber: number; validationStatus: string | null }>(`SELECT releaseNumber, validationStatus FROM [pub].[${m}_Legacy] ORDER BY releaseNumber`)).recordset;
    expect(got).toEqual([{ releaseNumber: 1, validationStatus: null }, { releaseNumber: r.number, validationStatus: 'warnings' }]);
  });
});
