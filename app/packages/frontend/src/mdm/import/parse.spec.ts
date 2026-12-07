import { describe, expect, it } from 'vitest';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import { parseFile } from './parse';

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
