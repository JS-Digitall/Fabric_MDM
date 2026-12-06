import { describe, expect, test } from 'vitest';
import { buildSelect, type AttrDef, type QueryRequest } from '../../functions/src/query.js';

const attrs: AttrDef[] = [
  ...Array.from({ length: 20 }, (_, i) => ({ code: `txt${String(i + 1).padStart(2, '0')}`, type: 'text' as const, length: 200, mandatory: false })),
  ...Array.from({ length: 10 }, (_, i) => ({ code: `num${String(i + 1).padStart(2, '0')}`, type: 'decimal' as const, precision: 18, scale: 2, mandatory: false })),
  ...Array.from({ length: 5 }, (_, i) => ({ code: `int${i + 1}`, type: 'int' as const, mandatory: false })),
  ...Array.from({ length: 3 }, (_, i) => ({ code: `dt${i + 1}`, type: 'date' as const, mandatory: false })),
  ...Array.from({ length: 2 }, (_, i) => ({ code: `bool${i + 1}`, type: 'bool' as const, mandatory: false })),
];
const readable = ['id', 'code', 'name', 'status', 'scope1', ...attrs.map((a) => a.code)];
const base: QueryRequest = { filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 50 };

describe('buildSelect (pure)', () => {
  test('rejects unknown field', () => {
    expect(() => buildSelect('s2b', 'Customer', readable, { ...base, filters: [{ field: 'nope', op: 'eq', value: 1 }] }, [{}])).toThrow(/field/i);
  });
  test('rejects non-readable field', () => {
    expect(() => buildSelect('s2b', 'Customer', ['id', 'code'], { ...base, orderBy: [{ field: 'txt01', dir: 'asc' }] }, [{}])).toThrow(/field/i);
  });
  test('rejects hostile identifiers', () => {
    expect(() => buildSelect('s2b', 'a]; drop table x;--', readable, base, [{}])).toThrow(/identifier/i);
  });
  test('caps pageSize at 500', () => {
    expect(buildSelect('s2b', 'Customer', readable, { ...base, pageSize: 10_000 }, [{}]).params.top).toBe(500);
  });
  test('no scope groups means no rows', () => {
    expect(buildSelect('s2b', 'Customer', readable, base, []).text).toContain('1 = 0');
  });
  test('scope groups become parameterized predicates', () => {
    const q = buildSelect('s2b', 'Customer', readable, base, [{ scope1: 'EMEA' }, { scope1: 'APAC' }]);
    expect(q.text).toMatch(/\[scope1\] = @/);
    expect(Object.values(q.params)).toEqual(expect.arrayContaining(['EMEA', 'APAC']));
  });
  test('values never appear in SQL text', () => {
    const q = buildSelect('s2b', 'Customer', readable,
      { ...base, filters: [{ field: 'txt01', op: 'contains', value: "x'; drop table y;--" }, { field: 'status', op: 'in', value: ['active', 'draft'] }] }, [{}]);
    expect(q.text).not.toContain('drop table');
    expect(q.text).not.toContain("'active'");
  });
});
