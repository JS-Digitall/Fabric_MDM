import { describe, expect, it } from 'vitest';
import type { EntityDto } from '@rayfin-app/shared';
import { HIDDEN } from './export';
import { autoMap, failedRowsCsv, mappingErrors, toImportRows, type Sheet, type Target } from './mapping';

const a = (code: string, name: string, dataType: string, access = 'write') => ({ code, name, dataType, access }) as never;
const entity = { attributes: [a('city', 'City', 'text'), a('zip', 'Zip', 'text'), a('born', 'Born', 'date'), a('n', 'Amount', 'int'),
  a('ro', 'Locked', 'text', 'read'), a('x1', 'Dup', 'text'), a('dup', 'Other', 'text')] } as unknown as EntityDto;
const sheet = (rows: Sheet['rows'], headers = ['c', 'n', 'z']): Sheet => ({ headers, rows, lines: rows.map((_, i) => i + 2), warning: null });

describe('autoMap', () => {
  it('maps by code or name, ignoring Status and unknowns', () => {
    expect(autoMap(['code', 'NAME', 'City', 'Status', 'Version', 'Unknown'], entity)).toEqual([
      { kind: 'code' }, { kind: 'name' }, { kind: 'attr', code: 'city' }, { kind: 'ignore' }, { kind: 'version' }, { kind: 'ignore' }]);
  });
  it('leaves Status unmapped when an attribute is also named Status', () => {
    const e = { attributes: [a('st', 'Status', 'text')] } as unknown as EntityDto;
    expect(autoMap(['Code', 'Status', 'Status', 'st'], e)).toEqual([{ kind: 'code' }, { kind: 'ignore' }, { kind: 'ignore' }, { kind: 'attr', code: 'st' }]);
  });
  it('ignores read-only attributes', () => {
    expect(autoMap(['Locked', 'ro'], entity)).toEqual([{ kind: 'ignore' }, { kind: 'ignore' }]);
  });
  it('ignores ambiguous headers and repeated targets', () => {
    const e = { attributes: [a('dup', 'Same', 'text'), a('other', 'dup', 'text')] } as unknown as EntityDto;
    expect(autoMap(['dup'], e)).toEqual([{ kind: 'ignore' }]);
    expect(autoMap(['City', ' city '], entity)).toEqual([{ kind: 'attr', code: 'city' }, { kind: 'ignore' }]);
  });
});

describe('mappingErrors', () => {
  it('needs a code and no duplicates', () => {
    expect(mappingErrors([{ kind: 'name' }])).toEqual(['Map one column to Code']);
    expect(mappingErrors([{ kind: 'code' }, { kind: 'attr', code: 'city' }, { kind: 'attr', code: 'city' }])).toEqual(['city is mapped twice']);
  });
});

describe('toImportRows', () => {
  const t: Target[] = [{ kind: 'code' }, { kind: 'attr', code: 'city' }, { kind: 'attr', code: 'born' }];
  it('omits blanks and trims', () => {
    const r = toImportRows(sheet([[' A ', '  ', null]]), t, entity);
    expect(r.rows).toEqual([{ line: 2, row: { code: 'A', values: {} } }]);
  });
  it('skips a (hidden) cell exactly like an empty one', () => {
    const t: Target[] = [{ kind: 'code' }, { kind: 'attr', code: 'city' }, { kind: 'attr', code: 'n' }];
    expect(toImportRows(sheet([['A', HIDDEN, HIDDEN]]), t, entity).rows).toEqual(toImportRows(sheet([['A', '', '']]), t, entity).rows);
    expect(toImportRows(sheet([['A', ` ${HIDDEN} `, 7]]), t, entity).rows[0].row).toEqual({ code: 'A', values: { n: 7 } });
  });
  it('formats dates', () => {
    const r = toImportRows(sheet([['A', 'x', new Date('2026-03-01T00:00:00Z')], ['B', 'x', new Date('2026-03-01T10:30:00Z')]]), t, entity);
    expect(r.rows.map((x) => x.row.values.born)).toEqual(['2026-03-01', '2026-03-01T10:30:00.000Z']);
  });
  it('stringifies numbers on text attributes, passes others through', () => {
    const r = toImportRows(sheet([['A', 1067, 5]]), [{ kind: 'code' }, { kind: 'attr', code: 'city' }, { kind: 'attr', code: 'n' }], entity);
    expect(r.rows[0].row.values).toEqual({ city: '1067', n: 5 });
  });
  it('rejects a fractional version', () => {
    const r = toImportRows(sheet([['A', '2.5']]), [{ kind: 'code' }, { kind: 'version' }], entity);
    expect(r.rows).toEqual([]);
    expect(r.errors).toEqual([{ line: 2, code: 'A', errors: [{ field: 'version', code: 'invalid', message: 'Version must be a whole number' }] }]);
    expect(toImportRows(sheet([['A', '3']]), [{ kind: 'code' }, { kind: 'version' }], entity).rows[0].row.version).toBe(3);
  });
  it('flags duplicate codes on every line and drops them', () => {
    const r = toImportRows(sheet([['A'], ['B'], ['A'], ['C'], ['A']].map((x) => [...x, ''])), t, entity);
    expect(r.rows.map((x) => x.row.code)).toEqual(['B', 'C']);
    expect(r.errors.map((e) => e.line)).toEqual([2, 4, 6]);
    expect(r.errors[0].errors[0]).toEqual({ field: 'code', code: 'duplicate', message: 'Appears more than once in the file' });
  });
  it('flags codes that differ only in case', () => {
    const r = toImportRows(sheet([['a1', ''], ['A1', '']]), t, entity);
    expect(r.rows).toEqual([]);
    expect(r.errors.map((e) => e.errors[0].message)).toEqual(['Appears more than once in the file', 'Appears more than once in the file']);
  });
  it("strips the formula-escape quote, but only before = + - @", () => {
    const r = toImportRows(sheet([["'=1+1", "'-2+3", "'x"]]), [{ kind: 'code' }, { kind: 'attr', code: 'city' }, { kind: 'attr', code: 'zip' }], entity);
    expect(r.rows[0].row).toEqual({ code: '=1+1', values: { city: '-2+3', zip: "'x" } });
  });
  it('flags an empty code', () => {
    const r = toImportRows(sheet([[' ', 'x']]), t, entity);
    expect(r.errors[0].errors[0]).toEqual({ field: 'code', code: 'required', message: 'Code is empty' });
  });
});

describe('failedRowsCsv', () => {
  it('writes headers + Error and only failed lines', () => {
    const out = failedRowsCsv(sheet([['A', 1, 'x'], ['B', 2, 'y'], ['C', 3, 'z']]), new Map([[3, 'bad; worse'], [4, 'oops']]));
    expect(out).toBe('﻿c,n,z,Error\r\nB,2,y,bad; worse\r\nC,3,z,oops');
  });
});
