import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { convertPackage, type MdsConversion } from '../../ops/src/mds.js';
import { importConfig, migrateMds } from '../../ops/src/runner.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { br, dh, pkg } from './mds-pkg.js';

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

  test.each([['ProductNW', 2], ['CustomerNW', 1], ['EmployeeNW', 2], ['Holidays', 3]] as const)(
    '%s migrates with its rules, every member active, valid and unchanged; a second run writes nothing', async (name, count) => {
      const conv = convert(name);
      const m = conv.config.models[0].code;
      expect(conv.errors).toEqual([]);
      expect((await run(conv)).members).toBe(Object.values(conv.members).reduce((n, ms) => n + ms.length, 0));
      let rules = 0;
      for (const e of conv.config.models[0].entities) {
        const r = await admin.functions.listBusinessRules.invoke({ input: { modelCode: m, entityCode: e.code } });
        if (!r.ok) throw new Error(JSON.stringify(r.errors));
        expect(r.value.map((x) => [x.name, x.enabled, x.priority, x.definition])).toEqual((e.businessRules ?? []).map((x) => [x.name, x.enabled, x.priority, x.definition]));
        rules += r.value.length;
        const rows = new Map((await all(m, e.code)).map((x) => [x.code, x]));
        const numeric = new Set(e.attributes.filter((a) => a.dataType === 'decimal').map((a) => a.code));
        const plain = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null).map(([k, v]) => [k, numeric.has(k) ? Number(v) : v]));
        expect(rows.size).toBe(conv.members[e.code].length);
        for (const x of conv.members[e.code]) {
          const row = rows.get(x.code)!;
          expect([x.code, row.status, row.validationStatus, row.name, plain(row.values)]).toEqual([x.code, 'active', 'valid', x.name, plain(x.values)]);
        }
      }
      expect(rules).toBe(count);
      const again = await importConfig(admin.functions, conv.config, { apply: false, allowConflicts: false, withReferenceData: false, log: quiet });
      expect([again.plan.steps, again.plan.conflicts]).toEqual([[], []]);
      expect((await run(conv)).members).toBe(0);
    });

  test('a member that breaks a migrated check is saved with a warning; the run succeeds', async () => {
    const conv = convertPackage(pkg('Shop', [{ name: 'Item', attrs: [{ name: 'Color' }], members: [{ code: 'A', values: { Color: 'Red' } }, { code: 'B' }] }], '',
      br({ name: 'Color needed', entity: 'Item', when: { op: 'And', conditions: [{ op: 'IsEqual', attr: 'Color', args: ['blank'] }] }, then: [{ op: 'Invalid', attr: 'Color' }] })), { modelCode: uniqueCode('shop') });
    expect((await run(conv)).members).toBe(2);
    expect((await all(conv.config.models[0].code, 'Item')).map((r) => [r.code, r.validationStatus])).toEqual([['A', 'valid'], ['B', 'warnings']]);
  });

  test('a rule that sets a value from a self-reference does not touch members while they load', async () => {
    const conv = convertPackage(pkg('Org', [{ name: 'Employee', attrs: [{ name: 'Manager', domain: 'Employee' }, { name: 'Color' }],
      members: [{ code: 'E1', values: { Manager: { code: 'E9' } } }, { code: 'E9', values: { Color: 'Red' } }] }], '',
    br({ name: 'Top', entity: 'Employee', when: { op: 'And', conditions: [{ op: 'IsEqual', attr: 'Manager', args: ['blank'] }] }, then: [{ op: 'DefaultsToValue', attr: 'Color', args: [{ value: 'Gold' }] }] })), { modelCode: uniqueCode('org') });
    await run(conv);
    expect((await all(conv.config.models[0].code, 'Employee')).map((r) => [r.code, r.values.Manager, r.values.Color])).toEqual([['E1', 'E9', null], ['E9', null, 'Red']]);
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
