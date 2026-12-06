import { describe, expect, test } from 'vitest';
import type sql from 'mssql';
import { buildSelect, createEntityTable, type AttrDef, type QueryRequest } from '../../functions/src/query.js';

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
  test('reserved schemas are refused as model codes', () => {
    for (const m of ['mdm', 'DBO', 'sys', 'guest', 'INFORMATION_SCHEMA']) {
      expect(() => buildSelect(m, 'RoleAssignment', readable, base, [{}])).toThrow(/reserved/i);
    }
  });
  test('values never appear in SQL text', () => {
    const q = buildSelect('s2b', 'Customer', readable,
      { ...base, filters: [{ field: 'txt01', op: 'contains', value: "x'; drop table y;--" }, { field: 'status', op: 'in', value: ['active', 'draft'] }] }, [{}]);
    expect(q.text).not.toContain('drop table');
    expect(q.text).not.toContain("'active'");
  });
});

describe('createEntityTable DDL (pure)', () => {
  const ddl = async (extra: AttrDef[], model = 'm1') => {
    const texts: string[] = [];
    const db = { batch: async (t: string) => { texts.push(t); } } as unknown as sql.ConnectionPool;
    await createEntityTable(db, model, 'E1', extra);
    return texts.join('\n');
  };
  test('rejects non-integer or out-of-range decimal precision/scale', async () => {
    const bad = [
      { precision: '18,2) NULL; DROP TABLE x;--' as unknown as number, scale: 2 },
      { precision: 39, scale: 2 }, { precision: 0, scale: 0 }, { precision: 10, scale: 11 }, { precision: 10, scale: 1.5 },
    ];
    for (const b of bad) {
      await expect(ddl([{ code: 'a', type: 'decimal', mandatory: false, ...b }])).rejects.toThrow(/precision|scale/i);
    }
  });
  test('rejects unknown attribute type', async () => {
    await expect(ddl([{ code: 'a', type: 'blob' as AttrDef['type'], mandatory: false }])).rejects.toThrow(/type/i);
  });
  test('text longer than 4000 maps to nvarchar(max), never silently shorter', async () => {
    expect(await ddl([{ code: 'a', type: 'text', length: 10_000, mandatory: false }])).toContain('[a] nvarchar(max)');
    await expect(ddl([{ code: 'a', type: 'text', length: 0, mandatory: false }])).rejects.toThrow(/length/i);
  });
  test('date/time columns use millisecond precision so JS Date cursors round-trip', async () => {
    const t = await ddl([{ code: 'd', type: 'date', mandatory: false }]);
    expect(t).toContain('[d] datetime2(3)');
    expect(t).toMatch(/\[modifiedAt\] datetime2\(3\)/);
  });
  test('reserved schema refused for new models', async () => {
    await expect(ddl([], 'mdm')).rejects.toThrow(/reserved/i);
  });
});
