// SPIKE S2b (throwaway): runtime DDL from metadata + typed filter -> parameterized SQL.
import sql from 'mssql';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  addAttribute, buildSelect, createEntityTable, cursorFor, type AttrDef, type QueryRequest,
} from '../../functions/src/spike/query.js';
import { sqlAdmin } from './sql.js';

const ROWS = 100_000;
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

describe('against SQL Server', () => {
  let db: sql.ConnectionPool;

  beforeAll(async () => {
    db = await sqlAdmin();
    await db.batch(`IF OBJECT_ID('s2b.Customer') IS NOT NULL DROP TABLE s2b.Customer;`);
    await createEntityTable(db, 's2b', 'Customer', attrs);
    const t = new sql.Table('s2b.Customer');
    t.create = false;
    t.columns.add('code', sql.NVarChar(100), { nullable: false });
    t.columns.add('name', sql.NVarChar(200), { nullable: true });
    t.columns.add('status', sql.NVarChar(20), { nullable: false });
    t.columns.add('scope1', sql.NVarChar(100), { nullable: true });
    t.columns.add('txt02', sql.NVarChar(200), { nullable: true });
    t.columns.add('txt05', sql.NVarChar(200), { nullable: true });
    t.columns.add('num01', sql.Decimal(18, 2), { nullable: true });
    const letters = 'ABCDEFGHIJ';
    for (let i = 0; i < ROWS; i++) {
      t.rows.add(`C${i}`, `Name ${i}`, i % 4 === 0 ? 'retired' : 'active', i % 2 ? 'EMEA' : 'APAC',
        `k${(i * 7919) % ROWS}`, `${letters[i % 10]}val${i}`, i === 42 ? 12345678901.23 : i / 100);
    }
    await db.request().bulk(t);
  }, 120_000);

  afterAll(async () => db.close());

  test('decimal 12345678901.23 round-trips exactly', async () => {
    const r = await db.request().query(`SELECT CAST(num01 AS nvarchar(40)) AS v FROM s2b.Customer WHERE code = 'C42'`);
    expect(r.recordset[0].v).toBe('12345678901.23');
  });

  test('filter + sort + keyset page 1 and 2 each under 2s', async () => {
    const req: QueryRequest = {
      filters: [{ field: 'status', op: 'eq', value: 'active' }, { field: 'txt05', op: 'startsWith', value: 'A' }],
      orderBy: [{ field: 'txt02', dir: 'asc' }], pageSize: 50,
    };
    const run = async (r: QueryRequest) => {
      const q = buildSelect('s2b', 'Customer', readable, r, [{ scope1: 'APAC' }]);
      const rq = db.request();
      for (const [k, v] of Object.entries(q.params)) rq.input(k, v);
      const t0 = performance.now();
      const res = await rq.query(q.text);
      return { rows: res.recordset, ms: performance.now() - t0 };
    };
    const p1 = await run(req);
    const p2 = await run({ ...req, after: cursorFor(p1.rows.at(-1), req.orderBy) });
    console.log(`S2b timings: page1 ${p1.ms.toFixed(0)} ms, page2 ${p2.ms.toFixed(0)} ms`);
    expect(p1.rows).toHaveLength(50);
    expect(p2.rows).toHaveLength(50);
    expect(p1.rows.every((r) => r.scope1 === 'APAC' && r.status === 'active' && r.txt05.startsWith('A'))).toBe(true);
    expect(p2.rows[0].txt02 >= p1.rows.at(-1).txt02).toBe(true);
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.id)).size).toBe(100);
    expect(p1.ms).toBeLessThan(2000);
    expect(p2.ms).toBeLessThan(2000);
  });

  test('add optional attribute to populated table', async () => {
    await addAttribute(db, 's2b', 'Customer', { code: 'extra1', type: 'text', length: 50, mandatory: false });
    const r = await db.request().query(`SELECT COUNT(*) AS n FROM s2b.Customer WHERE extra1 IS NULL`);
    expect(r.recordset[0].n).toBe(ROWS);
  });

  test('mandatory attribute on populated table is refused', async () => {
    await expect(addAttribute(db, 's2b', 'Customer', { code: 'extra2', type: 'int', mandatory: true })).rejects.toThrow(/mandatory/i);
  });
});
