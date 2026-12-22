import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { convertPackage, type MdsConversion } from '../../ops/src/mds.js';
import { dh, pkg, type Level } from './mds-pkg.js';

const northwind = (name: string): MdsConversion =>
  convertPackage(readFileSync(new URL(`../../../../samples/mds/northwind/${name}.pkg`, import.meta.url), 'utf8'));
const total = (c: MdsConversion) => Object.values(c.members).reduce((n, ms) => n + ms.length, 0);
const entity = (c: MdsConversion, code: string) => c.config.models[0].entities.find((e) => e.code === code)!;

describe('Northwind packages', () => {
  test('ProductNW: Category before Product, reference, members, report', () => {
    const c = northwind('ProductNW');
    expect(c.errors).toEqual([]);
    expect(c.config.models).toHaveLength(1);
    expect(c.config.models[0].code).toBe('ProductNW');
    expect(c.config.models[0].entities.map((e) => e.code).sort()).toEqual(['Category', 'Product']);
    expect(c.order).toEqual(['Category', 'Product']);
    expect(entity(c, 'Category').isReference).toBe(true);
    expect(entity(c, 'Product').isReference).toBe(false);
    expect(entity(c, 'Product').attributes).toContainEqual(expect.objectContaining({
      dataType: 'reference', reference: { modelCode: 'ProductNW', entityCode: 'Category' },
    }));
    expect(total(c)).toBe(87);
    expect(c.members.Category.some((m) => m.code === '-1')).toBe(true);
    expect(c.members.Product.some((m) => m.code === '-1')).toBe(true);
    expect(c.members.Product.find((m) => m.code === '1')).toEqual({ code: '1', name: 'Chai', values: { Category: '1' } });
    expect(entity(c, 'Product').businessRules).toHaveLength(2);
    expect(entity(c, 'Category').businessRules).toBeUndefined();
    expect(c.report.some((r) => /business rule/.test(r.object))).toBe(false);
    const byCategories = { code: 'by_Categories', name: 'by Categories', description: null,
      leaf: { modelCode: 'ProductNW', entityCode: 'Product' }, steps: [{ attributeCode: 'Category' }] };
    expect(c.hierarchies).toEqual([byCategories]);
    expect(c.config.models[0].hierarchies).toEqual([byCategories]);
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'renamed', object: 'derived hierarchy by Categories', detail: 'code by_Categories' }));
    expect(c.report.some((r) => /derived hierarch/.test(r.object) && r.kind === 'notMigrated')).toBe(false);
    expect(c.versionName).toBe('VERSION_1');
  });

  test('CustomerNW, EmployeeNW, Holidays', () => {
    const cu = northwind('CustomerNW');
    expect(total(cu)).toBe(92);
    expect(cu.members.Customer.some((m) => m.code === 'N/A')).toBe(true);
    expect(total(northwind('EmployeeNW'))).toBe(10);

    const h = northwind('Holidays');
    expect(total(h)).toBe(349);
    expect(h.members.Holidays.find((m) => m.code === '2013-01-01')?.values).toMatchObject({ Date: '2013-01-01', DateType: '1' });
    expect(entity(h, 'Holidays').attributes.find((a) => a.code === 'WorkDayHours'))
      .toMatchObject({ dataType: 'decimal', precision: 38, scale: 0 });
    expect(h.order.indexOf('DateType')).toBeLessThan(h.order.indexOf('Holidays'));
  });

  test.each(['ProductNW', 'CustomerNW', 'EmployeeNW', 'Holidays'])('%s: no errors, Code and Name become member code and name', (name) => {
    const c = northwind(name);
    expect(c.errors).toEqual([]);
    const codes = c.config.models[0].entities.flatMap((e) => e.attributes.map((a) => a.code.toLowerCase()));
    expect(codes).not.toContain('code');
    expect(codes).not.toContain('name');
    for (const e of c.config.models[0].entities) {
      expect(e).toMatchObject({ editMode: 'direct', fieldAccess: [], duplicateRules: [] });
      for (const a of e.attributes) expect(a).toMatchObject({ mandatory: false, isSensitive: false });
    }
    for (const ms of Object.values(c.members)) for (const m of ms) for (const v of Object.values(m.values)) expect(v).not.toBe('');
  });
});

describe('inline packages', () => {
  test('attribute codes are derived from names, changes reported', () => {
    const c = convertPackage(pkg('M', [{ name: 'Item', attrs: [{ name: 'Unit Price' }, { name: 'Status' }, { name: '1st' }],
      members: [{ code: 'A', values: { 'Unit Price': 'x', Status: 'y' } }] }]));
    expect(c.errors).toEqual([]);
    expect(entity(c, 'Item').attributes.map((a) => [a.code, a.name])).toEqual([['Unit_Price', 'Unit Price'], ['Status_2', 'Status'], ['x1st', '1st']]);
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'renamed', object: 'attribute Item.Unit Price', detail: expect.stringContaining('Unit_Price') }));
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'renamed', object: 'attribute Item.Status', detail: expect.stringContaining('Status_2') }));
    expect(c.members.Item).toEqual([{ code: 'A', name: 'A', values: { Unit_Price: 'x', Status_2: 'y' } }]);
  });

  test('a DateTime with a time of day is an error naming entity and member', () => {
    const c = convertPackage(pkg('M', [{ name: 'Day', attrs: [{ name: 'When', dataType: 'DateTime', info: 0 }],
      members: [{ code: 'd1', values: { When: '2013-01-01T00:00:00.000' } }, { code: 'd2', values: { When: '2013-01-01T10:30:00' } }] }]));
    expect(c.members.Day[0].values).toEqual({ When: '2013-01-01' });
    expect(c.errors).toEqual([expect.objectContaining({ entity: 'Day', member: 'd2' })]);
  });

  test('a member code with a leading space is an error', () => {
    const c = convertPackage(pkg('M', [{ name: 'E', members: [{ code: ' A' }, { code: 'N/A' }] }]));
    expect(c.errors).toEqual([expect.objectContaining({ entity: 'E', member: ' A' })]);
  });

  test.each(['😀'.repeat(51), 'A\u200BB', '\u200BA', 'A\u200B', 'A\u202EB'])('member code %j is a conversion error', (code) => {
    const c = convertPackage(pkg('M', [{ name: 'E', members: [{ code }] }]));
    expect(c.errors).toEqual([expect.objectContaining({ entity: 'E', member: code })]);
  });

  test('members of an entity not in the metadata are an error, not dropped', () => {
    const xml = pkg('M', [{ name: 'E', members: [{ code: 'A' }] }]).replace('<a:EntityId><a:Name>E</a:Name>', '<a:EntityId><a:Name>Ghost</a:Name>');
    expect(convertPackage(xml).errors).toEqual([expect.objectContaining({ entity: 'Ghost', member: 'A' })]);
  });

  test('a domain value without a member code is an error, not dropped', () => {
    const c = convertPackage(pkg('M', [{ name: 'T' }, { name: 'E', attrs: [{ name: 'Kind', domain: 'T' }], members: [{ code: 'A', values: { Kind: 'x' } }] }]));
    expect(c.errors).toEqual([expect.objectContaining({ entity: 'E', member: 'A', message: expect.stringContaining('Kind') })]);
  });

  test('two entities pointing at each other is a cycle', () => {
    const c = convertPackage(pkg('M', [{ name: 'A', attrs: [{ name: 'b', domain: 'B' }] }, { name: 'B', attrs: [{ name: 'a', domain: 'A' }] }]));
    expect(c.errors.map((e) => e.message).join(' ')).toMatch(/cycle/i);
  });

  test('a self-referencing domain attribute and a recursive derived hierarchy convert', () => {
    const c = convertPackage(pkg('M', [{ name: 'Employee', attrs: [{ name: 'Manager', domain: 'Employee' }],
      members: [{ code: 'E1', values: { Manager: { code: 'E9' } } }, { code: 'E9' }] }],
    dh('Org', [{ entity: 'Employee', foreign: 'Employee', attr: 'Manager', recursive: true }, { entity: 'Employee' }])));
    expect(c.errors).toEqual([]);
    expect(c.order).toEqual(['Employee']);
    expect(entity(c, 'Employee').attributes[0]).toMatchObject({ code: 'Manager', dataType: 'reference', reference: { modelCode: 'M', entityCode: 'Employee' } });
    expect(entity(c, 'Employee').isReference).toBe(false);
    expect(c.members.Employee[0].values).toEqual({ Manager: 'E9' });
    expect(c.hierarchies).toEqual([{ code: 'Org', name: 'Org', description: null, leaf: { modelCode: 'M', entityCode: 'Employee' }, steps: [{ attributeCode: 'Manager' }] }]);
    expect(c.report).toEqual([]);
  });

  // Product -> Sub -> Cat, with the given changes to the levels (top first: Cat, Sub, Product).
  const three = (change: (l: Level[]) => void, anchor = true) => {
    const levels: Level[] = [{ entity: 'Cat', foreign: 'Sub', attr: 'Cat' }, { entity: 'Sub', foreign: 'Product', attr: 'Sub' }, { entity: 'Product' }];
    change(levels);
    return convertPackage(pkg('M', [{ name: 'Cat' }, { name: 'Sub', attrs: [{ name: 'Cat', domain: 'Cat' }] }, { name: 'Product', attrs: [{ name: 'Sub', domain: 'Sub' }] }],
      dh('Tree', levels, anchor)));
  };

  test('a three-level hierarchy converts bottom up', () => {
    const c = three(() => {});
    expect(c.errors).toEqual([]);
    expect(c.hierarchies).toEqual([expect.objectContaining({ code: 'Tree', leaf: { modelCode: 'M', entityCode: 'Product' }, steps: [{ attributeCode: 'Sub' }, { attributeCode: 'Cat' }] })]);
  });

  test('a many-to-many level skips the hierarchy, reported', () => {
    const c = three((l) => { l[0].type = 'ManyToMany'; });
    expect(c.hierarchies).toEqual([]);
    expect(c.config.models[0].hierarchies).toBeUndefined();
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'notMigrated', object: 'derived hierarchy Tree', detail: expect.stringContaining('ManyToMany') }));
  });

  test('a level over an explicit hierarchy skips the hierarchy, reported', () => {
    const c = three((l) => { l[0].type = 'Hierarchy'; });
    expect(c.hierarchies).toEqual([]);
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'notMigrated', object: 'derived hierarchy Tree' }));
  });

  test('a hidden level that breaks the chain skips the hierarchy, reported', () => {
    const c = three((l) => { l[1].visible = false; });
    expect(c.hierarchies).toEqual([]);
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'notMigrated', object: 'derived hierarchy Tree', detail: expect.stringContaining('hidden') }));
  });

  test('a hidden top level is left out and reported; the rest converts', () => {
    const c = three((l) => { l[0].visible = false; });
    expect(c.hierarchies).toEqual([expect.objectContaining({ code: 'Tree', steps: [{ attributeCode: 'Sub' }] })]);
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'notMigrated', object: 'derived hierarchy Tree, level Cat', detail: expect.stringContaining('hidden') }));
  });

  test('AnchorNullRecursions false converts and is reported', () => {
    const c = three(() => {}, false);
    expect(c.hierarchies).toHaveLength(1);
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'notMigrated', object: 'derived hierarchy Tree', detail: expect.stringContaining('AnchorNullRecursions') }));
  });

  test('a hierarchy named like an entity gets another code', () => {
    const c = convertPackage(pkg('M', [{ name: 'Cat' }, { name: 'Item', attrs: [{ name: 'Cat', domain: 'Cat' }] }],
      dh('Item', [{ entity: 'Cat', foreign: 'Item', attr: 'Cat' }, { entity: 'Item' }])));
    expect(c.hierarchies.map((h) => h.code)).toEqual(['Item_2']);
  });

  test('a reserved model code needs modelCode', () => {
    expect(convertPackage(pkg('dbo', [{ name: 'E' }])).errors).toHaveLength(1);
    const c = convertPackage(pkg('dbo', [{ name: 'E', attrs: [{ name: 'Other', domain: 'E2' }] }, { name: 'E2' }]), { modelCode: 'NW' });
    expect(c.errors).toEqual([]);
    expect(c.config.models[0]).toMatchObject({ code: 'NW', name: 'dbo' });
    expect(entity(c, 'E').attributes[0].reference).toEqual({ modelCode: 'NW', entityCode: 'E2' });
  });

  test('Text over 4000 has no length; Number keeps its scale; File is not migrated', () => {
    const c = convertPackage(pkg('M', [{ name: 'E', attrs: [
      { name: 'Long', info: 5000 }, { name: 'Short', info: 10 }, { name: 'Amount', dataType: 'Number', info: 2 },
      { name: 'Site', dataType: 'Link', info: 200 }, { name: 'Doc', type: 'File' },
    ], members: [{ code: 'A', values: { Amount: '7.5', Doc: 'x.pdf' } }] }]));
    const attrs = entity(c, 'E').attributes;
    expect(attrs.map((a) => [a.code, a.dataType, a.length, a.precision, a.scale])).toEqual([
      ['Long', 'text', null, null, null], ['Short', 'text', 10, null, null], ['Amount', 'decimal', null, 38, 2], ['Site', 'text', 200, null, null],
    ]);
    expect(c.members.E[0].values).toEqual({ Amount: '7.5' });
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'notMigrated', object: 'attribute E.Doc' }));
  });

  test('exportedAt comes from now', () => {
    expect(convertPackage(pkg('M', [{ name: 'E' }]), { now: new Date('2026-12-15T00:00:00Z') }).config)
      .toMatchObject({ format: 'fabric-mdm-config', version: 1, exportedAt: '2026-12-15T00:00:00.000Z' });
  });

  test.each(['<foo/>', '', '{"format":"fabric-mdm-config"}', '<Package><metadata/></Package>', '<<<'])('%j is not a package', (xml) => {
    expect(() => convertPackage(xml)).toThrow(/^Not an MDS model package/);
  });
});
