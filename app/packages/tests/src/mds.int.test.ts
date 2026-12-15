import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { convertPackage, type MdsConversion } from '../../ops/src/mds.js';
import { migrateMds } from '../../ops/src/runner.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { dh, pkg } from './mds-pkg.js';

const ADMIN = 'mds-admin@example.com';
const quiet = () => {};
const convert = (name: string, modelCode = uniqueCode('nw')): MdsConversion =>
  convertPackage(readFileSync(new URL(`../../../../samples/mds/northwind/${name}.pkg`, import.meta.url), 'utf8'), { modelCode });
const run = (conv: MdsConversion, apply = true) => migrateMds(admin.functions, conv, { apply, log: quiet });
const all = async (modelCode: string, entityCode: string) =>
  (await admin.functions.queryMembers.invoke({ input: { modelCode, entityCode, filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 500 } })).rows;

let admin: TestClient;
beforeAll(async () => {
  await grant(ADMIN, 'administrator');
  admin = await signInAs(ADMIN);
});

describe('mds migrate', () => {
  test('ProductNW migrates; a second run writes nothing', async () => {
    const conv = convert('ProductNW');
    const m = conv.config.models[0].code;
    expect((await run(conv)).members).toBe(87);
    for (const e of ['Category', 'Product']) {
      const rows = await all(m, e);
      expect(rows).toHaveLength(conv.members[e].length);
      expect(rows.every((r) => r.status === 'active')).toBe(true);
    }
    expect((await all(m, 'Product')).find((r) => r.code === '-1')!.values.Category).toBe('-1');

    expect((await run(conv)).members).toBe(0);
    const history = await admin.functions.getMemberHistory.invoke({ input: { modelCode: m, entityCode: 'Product', code: '1' } });
    expect(history).toHaveLength(1);
  });

  test.each(['CustomerNW', 'EmployeeNW', 'Holidays'])('%s migrates with every member active; a second run writes nothing', async (name) => {
    const conv = convert(name);
    const m = conv.config.models[0].code;
    expect(conv.errors).toEqual([]);
    const want = Object.values(conv.members).reduce((n, ms) => n + ms.length, 0);
    expect((await run(conv)).members).toBe(want);
    for (const e of conv.order) {
      const rows = await all(m, e);
      expect(rows).toHaveLength(conv.members[e].length);
      expect(rows.every((r) => r.status === 'active')).toBe(true);
    }
    expect((await run(conv)).members).toBe(0);
  });

  test('without apply nothing is written', async () => {
    const conv = convert('Holidays', 'NW_DRY');
    expect(await run(conv, false)).toEqual({ members: 0 });
    expect((await admin.functions.getCatalog.invoke({ input: {} })).models.some((x) => x.code === 'NW_DRY')).toBe(false);
  });

  test('a Product name of 201 characters stops the run with its code', async () => {
    const conv = convert('ProductNW');
    conv.members.Product[0].name = 'x'.repeat(201);
    await expect(run(conv)).rejects.toThrow(`'${conv.members.Product[0].code}'`);
  });

  test('a Number with more decimals than its scale is refused, not rounded', async () => {
    const conv = convert('Holidays');
    const row = conv.members.Holidays.find((r) => 'WorkDayHours' in r.values)!;
    row.values.WorkDayHours = '7.5';
    await expect(run(conv)).rejects.toThrow(`'${row.code}'`);
  });

  test('a domain value pointing at a member outside the package is refused', async () => {
    const conv = convert('ProductNW');
    const row = conv.members.Product.find((r) => r.code === '1')!;
    row.values.Category = 'nope';
    await expect(run(conv)).rejects.toThrow(`'1'`);
  });

  test('a member referencing a later member of its own entity migrates; the recursive hierarchy reads', async () => {
    const m = uniqueCode('emp');
    const conv = convertPackage(pkg('Org', [{ name: 'Employee', attrs: [{ name: 'Manager', domain: 'Employee' }],
      members: [{ code: 'E1', values: { Manager: { code: 'E9' } } }, { code: 'E9' }] }],
    dh('Org', [{ entity: 'Employee', foreign: 'Employee', attr: 'Manager', recursive: true }, { entity: 'Employee' }])), { modelCode: m });
    expect(conv.errors).toEqual([]);
    expect((await run(conv)).members).toBe(2);
    const rows = await all(m, 'Employee');
    expect(rows.map((r) => [r.code, r.status, r.values.Manager])).toEqual([['E1', 'active', 'E9'], ['E9', 'active', null]]);
    const tree = await admin.functions.readHierarchy.invoke({ input: { modelCode: m, hierarchyCode: 'Org', pageSize: 500 } });
    expect(tree.rows.map((r) => [r.code, r.parentCode])).toEqual([['E1', 'E9'], ['E9', null]]);
    expect((await run(conv)).members).toBe(0);
  });

  test('conversion errors block apply', async () => {
    const conv = convert('ProductNW');
    conv.errors.push({ message: 'boom' });
    await expect(run(conv)).rejects.toThrow('Conversion has errors');
    expect((await admin.functions.getCatalog.invoke({ input: {} })).models.some((x) => x.code === conv.config.models[0].code)).toBe(false);
  });
});
