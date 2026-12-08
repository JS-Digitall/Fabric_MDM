import { describe, expect, it } from 'vitest';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import type { EntityDto } from '@rayfin-app/shared';
import { parseFile } from './parse';
import { failedRowsCsv, toImportRows } from './mapping';

const csv = (text: string, name = 'a.csv') => new File([text], name, { type: 'text/csv' });

describe('parseFile', () => {
  it('reads a ;-delimited CSV with BOM', async () => {
    const s = await parseFile(csv('﻿Straße;Code\r\nx;1\r\n'));
    expect(s.headers).toEqual(['Straße', 'Code']);
    expect(s.rows).toEqual([['x', '1']]);
    expect(s.warning).toBeNull();
  });
  it('keeps a quoted comma in one cell', async () => {
    const s = await parseFile(csv('a,b\n"x,y",z\n'));
    expect(s.rows).toEqual([['x,y', 'z']]);
  });
  it('drops empty lines', async () => {
    const s = await parseFile(csv('a,b\n\n1,2\n  ,\n3,4\n'));
    expect(s.rows).toEqual([['1', '2'], ['3', '4']]);
  });
  it('reads a Windows-1252 CSV', async () => {
    // ß and ö are single bytes in Windows-1252, the same as their Latin-1 code points
    const s = await parseFile(new File([Uint8Array.from('Straße;Köln\r\nx;y\r\n', (c) => c.charCodeAt(0))], 'a.csv'));
    expect(s.headers).toEqual(['Straße', 'Köln']);
    expect(s.rows).toEqual([['x', 'y']]);
    expect(s.warning).toBeNull();
  });
  it('warns on replacement characters', async () => {
    const s = await parseFile(csv('a\nStra�e\n'));
    expect(s.warning).toBe('Save the file as CSV UTF-8 and try again');
  });
  it('reads an xlsx with a number and a date', async () => {
    const d = new Date(Date.UTC(2026, 2, 1));
    const blob = await writeXlsxFile([
      [{ value: 'Code' }, { value: 'N' }, { value: 'D' }],
      [{ value: 'A', type: String }, { value: 12, type: Number }, { value: d, type: Date, format: 'yyyy-mm-dd' }],
    ]).toBlob();
    const s = await parseFile(new File([blob], 'a.xlsx'));
    expect(s.headers).toEqual(['Code', 'N', 'D']);
    expect(s.rows[0][0]).toBe('A');
    expect(s.rows[0][1]).toBe(12);
    expect(s.rows[0][2]).toBeInstanceOf(Date);
    expect((s.rows[0][2] as Date).toISOString()).toBe(d.toISOString());
  });
  it('rejects other extensions', async () => {
    await expect(parseFile(csv('a', 'a.txt'))).rejects.toThrow('Use an .xlsx or .csv file');
  });
});

describe('line numbers', () => {
  it('keep the spreadsheet line across skipped blank rows', async () => {
    const s = await parseFile(csv('code,x\nA,1\n\n\nB,2\n'));
    expect(s.lines).toEqual([2, 5]);
    const r = toImportRows(s, [{ kind: 'code' }, { kind: 'version' }], { attributes: [] } as unknown as EntityDto);
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => x.line)).toEqual([2, 5]);
    const bad = toImportRows(s, [{ kind: 'code' }, { kind: 'version' }], { attributes: [] } as unknown as EntityDto);
    expect(bad.rows).toHaveLength(2);
    const v = toImportRows({ ...s, rows: [['A', 'x'], ['B', 'y']] }, [{ kind: 'code' }, { kind: 'version' }], { attributes: [] } as unknown as EntityDto);
    expect(v.errors.map((e) => e.line)).toEqual([2, 5]);
    expect(failedRowsCsv(s, new Map([[5, 'bad']]))).toContain('B,2,bad');
  });
});
