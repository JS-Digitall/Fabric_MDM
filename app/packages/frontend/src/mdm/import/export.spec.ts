import { describe, expect, it } from 'vitest';
import type { EntityDto, HierarchyRow, MemberRow } from '@rayfin-app/shared';
import { exportColumns, exportFileName, hierarchyColumns, toCsv, toXlsx } from './export';
import { autoMap, toImportRows } from './mapping';
import { parseFile } from './parse';

const a = (code: string, name: string, dataType: string, displayOrder: number, access = 'write') => ({ code, name, dataType, displayOrder, access }) as never;
const entity = { attributes: [a('born', 'Born', 'date', 3), a('hidden', 'Hidden', 'text', 2, 'none'), a('city', 'City', 'text', 1),
  a('amount', 'Amount', 'decimal', 4), a('ro', 'Locked', 'text', 5, 'read')] } as unknown as EntityDto;
const member = (code: string, version: number, values: MemberRow['values']): MemberRow =>
  ({ id: code, code, name: `N ${code}`, status: 'active', version, modifiedBy: null, modifiedAt: '', values, masked: [], validationStatus: 'notValidated', validationIssues: [] });
const rows = [member('A', 3, { city: 'Berlin, DE', born: '2026-03-01', amount: '12.50', ro: 'x' }),
  member('B', 1, { city: 'Köln', born: '2026-03-01T10:30:00.000Z', amount: null, ro: 'y' })];

describe('exportColumns', () => {
  it('skips access none and keeps display order', () => {
    expect(exportColumns(entity).map((c) => c.header)).toEqual(['Code', 'Name', 'Status', 'Version', 'City', 'Born', 'Amount', 'Locked']);
  });
});

describe('toCsv', () => {
  it('has a BOM, a header line and quotes commas', async () => {
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await toCsv(exportColumns(entity), rows).arrayBuffer());
    expect(text.startsWith('﻿Code,Name,Status,Version,City,')).toBe(true);
    expect(text).toContain('"Berlin, DE"');
  });
  it('round-trips through the import mapping', async () => {
    const sheet = await parseFile(new File([toCsv(exportColumns(entity), rows)], 'x.csv'));
    const { rows: out, errors } = toImportRows(sheet, autoMap(sheet.headers, entity), entity);
    expect(errors).toEqual([]);
    expect(out.map((r) => r.row)).toEqual([
      { code: 'A', name: 'N A', version: 3, values: { city: 'Berlin, DE', born: '2026-03-01', amount: '12.50' } },
      { code: 'B', name: 'N B', version: 1, values: { city: 'Köln', born: '2026-03-01T10:30:00.000Z' } },
    ]);
  });
});

describe('formula escaping', () => {
  const e = { attributes: [a('city', 'City', 'text', 1), a('amount', 'Amount', 'decimal', 2)] } as unknown as EntityDto;
  const ms = [{ ...member('A', 1, { city: '=1+1', amount: '-5' }), name: '-2+3' }, member('B', 1, { city: '@x', amount: '-1.5' })];
  it('quotes formula-like text but not negative numbers', async () => {
    const text = await toCsv(exportColumns(e), ms).text();
    expect(text).toContain(`A,"'-2+3",active,1,"'=1+1",-5`);
    expect(text).toContain(`B,N B,active,1,"'@x",-1.5`);
  });
  it('imports the escaped cells back as the original', async () => {
    const sheet = await parseFile(new File([toCsv(exportColumns(e), ms)], 'x.csv'));
    const { rows: out } = toImportRows(sheet, autoMap(sheet.headers, e), e);
    expect(out.map((r) => r.row)).toEqual([
      { code: 'A', name: '-2+3', version: 1, values: { city: '=1+1', amount: '-5' } },
      { code: 'B', name: 'N B', version: 1, values: { city: '@x', amount: '-1.5' } },
    ]);
  });
});

describe('Status attribute', () => {
  const e = { attributes: [a('st', 'Status', 'text', 1)] } as unknown as EntityDto;
  it('round-trips when the steward maps the attribute column by hand', async () => {
    const sheet = await parseFile(new File([toCsv(exportColumns(e), [member('A', 2, { st: 'gold' })])], 'x.csv'));
    const targets = autoMap(sheet.headers, e);
    expect(targets.slice(2)).toEqual([{ kind: 'ignore' }, { kind: 'version' }, { kind: 'ignore' }]);
    targets[4] = { kind: 'attr', code: 'st' };
    expect(toImportRows(sheet, targets, e).rows[0].row).toEqual({ code: 'A', name: 'N A', version: 2, values: { st: 'gold' } });
  });
});

describe('toXlsx', () => {
  it('keeps decimals past 15 digits as text', async () => {
    const e = { attributes: [a('amount', 'Amount', 'decimal', 1)] } as unknown as EntityDto;
    const s = await parseFile(new File([await toXlsx(exportColumns(e), [member('A', 1, { amount: '1234567890123456.78' }), member('B', 1, { amount: '-123456789012345' })])], 'x.xlsx'));
    expect(s.rows.map((r) => r[4])).toEqual(['1234567890123456.78', -123456789012345]);
  });
  it('round-trips numbers and dates', async () => {
    const sheet = await parseFile(new File([await toXlsx(exportColumns(entity), rows)], 'x.xlsx'));
    expect(sheet.rows[0][5]).toBeInstanceOf(Date);
    const { rows: out, errors } = toImportRows(sheet, autoMap(sheet.headers, entity), entity);
    expect(errors).toEqual([]);
    expect(out.map((r) => r.row.values)).toEqual([{ city: 'Berlin, DE', born: '2026-03-01', amount: 12.5 }, { city: 'Köln', born: '2026-03-01T10:30:00.000Z' }]);
    expect(out[0].row.version).toBe(3);
  });
});

describe('typed columns', () => {
  const e = { attributes: [a('n1', 'Name', 'int', 1), a('v1', 'Version', 'text', 2)] } as unknown as EntityDto;
  it('keys cell kinds by column, not header', async () => {
    const m = member('A', 2, { n1: 7, v1: '007' });
    const s = await parseFile(new File([await toXlsx(exportColumns(e), [m])], 'x.xlsx'));
    expect(s.rows[0].slice(0, 6)).toEqual(['A', 'N A', 'active', 2, 7, '007']);
  });
});

describe('masked values', () => {
  const e = { attributes: [a('city', 'City', 'text', 1), a('amount', 'Amount', 'int', 2)] } as unknown as EntityDto;
  const m = { ...member('A', 1, { city: null, amount: null }), masked: ['city', 'amount'] };
  it('export as (hidden), not empty', async () => {
    expect(await toCsv(exportColumns(e), [m]).text()).toContain('A,N A,active,1,(hidden),(hidden)');
    const s = await parseFile(new File([await toXlsx(exportColumns(e), [m])], 'x.xlsx'));
    expect(s.rows[0].slice(4)).toEqual(['(hidden)', '(hidden)']);
  });
  it('are left out when the export is imported again', async () => {
    const v = { ...member('B', 2, { city: 'Köln', amount: 3 }), masked: [] };
    for (const file of [new File([toCsv(exportColumns(e), [m, v])], 'x.csv'), new File([await toXlsx(exportColumns(e), [m, v])], 'x.xlsx')]) {
      const sheet = await parseFile(file);
      const { rows: out, errors } = toImportRows(sheet, autoMap(sheet.headers, e), e);
      expect(errors).toEqual([]);
      expect(out[0].row).toEqual({ code: 'A', name: 'N A', version: 1, values: {} });
      // CSV numbers come back as text, Excel ones as numbers; the server reads both
      expect(out[1].row).toMatchObject({ code: 'B', values: { city: 'Köln', amount: expect.anything() } });
    }
  });
});

describe('hierarchy export', () => {
  const rows: HierarchyRow[] = [
    { level: 1, modelCode: 'pim', entityCode: 'Category', code: 'Food', name: '=Food', parentLevel: null, parentCode: null },
    { level: 0, modelCode: 'pim', entityCode: 'Product', code: 'Apple', name: null, parentLevel: 1, parentCode: 'Food' },
  ];
  it('has the hierarchy columns and escapes formulas', async () => {
    expect((await toCsv(hierarchyColumns, rows).text()).split('\r\n')).toEqual([
      'Level,Entity,Code,Name,Parent level,Parent code', `1,Category,Food,"'=Food",,`, '0,Product,Apple,,1,Food',
    ]);
  });
  it('writes levels as numbers in Excel', async () => {
    const s = await parseFile(new File([await toXlsx(hierarchyColumns, rows)], 'x.xlsx'));
    expect(s.rows[1]).toEqual([0, 'Product', 'Apple', null, 1, 'Food']);
  });
});

describe('exportFileName', () => {
  it('uses the local date', () => {
    expect(exportFileName('crm', 'Customer', 'csv', new Date(2026, 11, 8, 23, 30))).toBe('crm_Customer_2026-12-08.csv');
  });
  it('uses model, entity and date', () => {
    expect(exportFileName('crm', 'Customer', 'csv', new Date(2026, 11, 8))).toBe('crm_Customer_2026-12-08.csv');
  });
});
