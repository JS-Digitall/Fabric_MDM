import { describe, expect, it } from 'vitest';
import type { AttributeDto, MemberRow } from '@rayfin-app/shared';
import { chunk, parseTsv, toCellValue, withEdit } from './grid-edit';

const attr = (dataType: AttributeDto['dataType']) => ({ code: 'a', dataType }) as AttributeDto;
const row = { id: '1', code: 'C1', name: 'Old', version: 3, values: { segment: 'SMB' }, masked: [] } as unknown as MemberRow;

describe('parseTsv', () => {
  it('splits rows and cells without a trailing empty row', () => {
    expect(parseTsv('a\tb\r\nc\td\r\n')).toEqual([['a', 'b'], ['c', 'd']]);
  });
  it('handles quoted cells', () => {
    expect(parseTsv('"x\ty"\t"line1\nline2"\t"say ""hi"""')).toEqual([['x\ty', 'line1\nline2', 'say "hi"']]);
  });
  it('returns no rows for empty input', () => expect(parseTsv('')).toEqual([]));
  it('handles single and empty cells', () => {
    expect(parseTsv('one')).toEqual([['one']]);
    expect(parseTsv('a\t\tc')).toEqual([['a', '', 'c']]);
  });
});

describe('toCellValue', () => {
  it('maps blank to null and keeps text verbatim', () => {
    expect(toCellValue(attr('text'), '  ')).toBeNull();
    expect(toCellValue(attr('text'), ' Acme ')).toBe(' Acme ');
  });
  it('trims numbers and dates to strings', () => {
    expect(toCellValue(attr('decimal'), ' 12.50 ')).toBe('12.50');
    expect(toCellValue(attr('int'), '7')).toBe('7');
    expect(toCellValue(attr('date'), '2026-12-07')).toBe('2026-12-07');
  });
  it('parses booleans and leaves junk for the server', () => {
    for (const t of ['Yes', 'yes', 'TRUE', '1']) expect(toCellValue(attr('bool'), t)).toBe(true);
    for (const f of ['No', 'false', '0']) expect(toCellValue(attr('bool'), f)).toBe(false);
    expect(toCellValue(attr('bool'), 'maybe')).toBe('maybe');
  });
});

describe('withEdit', () => {
  it('returns undefined when nothing differs', () => {
    expect(withEdit(undefined, row, 'segment', 'SMB')).toBeUndefined();
    const set = withEdit(undefined, row, 'segment', 'ENT');
    expect(set).toEqual({ baseVersion: 3, values: { segment: 'ENT' } });
    expect(withEdit(set, row, 'segment', 'SMB')).toBeUndefined();
  });
  it('treats 7 and '7' as equal', () => {
    const r = { ...row, values: { n: 7 } } as MemberRow;
    expect(withEdit(undefined, r, 'n', '7')).toBeUndefined();
    expect(withEdit(undefined, r, 'n', '8')).toEqual({ baseVersion: 3, values: { n: '8' } });
    expect(withEdit(undefined, r, 'n', null)).toEqual({ baseVersion: 3, values: { n: null } });
  });
  it('tracks name and keeps the first baseVersion', () => {
    const e = withEdit(undefined, row, 'name', 'New');
    expect(e).toEqual({ baseVersion: 3, name: 'New', values: {} });
    expect(withEdit(e, { ...row, version: 4 }, 'segment', 'ENT')).toEqual({ baseVersion: 3, name: 'New', values: { segment: 'ENT' } });
  });
});

describe('chunk', () => {
  it('splits into pieces', () => expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]));
});
