import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { convertPackage, type MdsConversion } from '../../ops/src/mds.js';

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
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'notMigrated', object: 'business rules', count: 2, epic: 'E13b' }));
    expect(c.report).toContainEqual(expect.objectContaining({ kind: 'notMigrated', object: 'derived hierarchies', count: 1, epic: 'E10' }));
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

// A minimal package: entities with attributes and leaf members, in the shape MDS writes.
type Attr = { name: string; type?: string; dataType?: string; info?: number; domain?: string };
type Mem = { code: string; name?: string; values?: Record<string, string | { code: string }> };
function pkg(model: string, entities: { name: string; attrs?: Attr[]; members?: Mem[] }[]): string {
  const attr = (a: Attr) => `<a:MetadataAttribute><a:Identifier><a:Name>${a.name}</a:Name><a:MemberType>Leaf</a:MemberType></a:Identifier>`
    + `<a:AttributeType>${a.type ?? (a.domain ? 'Domain' : 'FreeForm')}</a:AttributeType><a:DataType>${a.dataType ?? 'Text'}</a:DataType>`
    + `<a:DataTypeInformation>${a.info ?? 50}</a:DataTypeInformation><a:DisplayWidth>100</a:DisplayWidth>`
    + `${a.domain ? `<a:DomainEntityId><a:Name>${a.domain}</a:Name></a:DomainEntityId>` : '<a:DomainEntityId/>'}<a:SortOrder>20</a:SortOrder></a:MetadataAttribute>`;
  const sys = '<a:MetadataAttribute><a:Identifier><a:Name>Name</a:Name><a:MemberType>Leaf</a:MemberType></a:Identifier><a:AttributeType>FreeForm</a:AttributeType>'
    + '<a:DataType>Text</a:DataType><a:DataTypeInformation>250</a:DataTypeInformation><a:IsName>true</a:IsName><a:IsSystem>true</a:IsSystem></a:MetadataAttribute>'
    + '<a:MetadataAttribute><a:Identifier><a:Name>Code</a:Name><a:MemberType>Leaf</a:MemberType></a:Identifier><a:AttributeType>FreeForm</a:AttributeType>'
    + '<a:DataType>Text</a:DataType><a:DataTypeInformation>250</a:DataTypeInformation><a:IsCode>true</a:IsCode><a:IsSystem>true</a:IsSystem></a:MetadataAttribute>';
  const value = (v: string | { code: string }) => typeof v === 'string'
    ? `<a:Value i:type="b:string" xmlns:b="http://www.w3.org/2001/XMLSchema">${v}</a:Value>`
    : `<a:Value i:type="a:MemberIdentifier"><a:Code>${v.code}</a:Code><a:MemberType>Leaf</a:MemberType></a:Value>`;
  const member = (m: Mem) => `<a:Member><a:MemberId><a:Name>${m.name ?? m.code}</a:Name><a:Code>${m.code}</a:Code><a:MemberType>Leaf</a:MemberType></a:MemberId>`
    + `<a:Attributes>${Object.entries(m.values ?? {}).map(([k, v]) => `<a:Attribute><a:Identifier><a:Name>${k}</a:Name></a:Identifier>${value(v)}</a:Attribute>`).join('')}</a:Attributes></a:Member>`;
  return '<Package xmlns="http://schemas.datacontract.org/2004/07/Microsoft.MasterDataServices.Deployment" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">'
    + '<metadata xmlns:a="http://schemas.microsoft.com/sqlserver/masterdataservices/2009/09"><a:Models><a:Model>'
    + `<a:Identifier><a:Name>${model}</a:Name></a:Identifier><a:Entities>`
    + entities.map((e) => `<a:Entity><a:Identifier><a:Name>${e.name}</a:Name></a:Identifier><a:MemberTypes><a:EntityMemberType><a:Attributes>`
      + sys + (e.attrs ?? []).map(attr).join('') + '</a:Attributes><a:Type>Leaf</a:Type></a:EntityMemberType></a:MemberTypes></a:Entity>').join('')
    + '</a:Entities></a:Model></a:Models></metadata><masterData xmlns:a="http://schemas.microsoft.com/sqlserver/masterdataservices/2009/09">'
    + entities.map((e) => `<a:EntityMembers><a:EntityId><a:Name>${e.name}</a:Name></a:EntityId><a:MemberType>Leaf</a:MemberType>`
      + `<a:Members>${(e.members ?? []).map(member).join('')}</a:Members></a:EntityMembers>`).join('')
    + '</masterData></Package>';
}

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
