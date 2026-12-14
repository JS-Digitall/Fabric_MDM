import { describe, expect, test } from 'vitest';
import sql from 'mssql';
import type { OrderBy } from '@rayfin-app/shared';
import {
  addColumn, bindParams, buildSelect, createEntityTable, cursorFor, paramFor, selectList, SYSTEM_FIELDS, type FieldDef,
} from '../../functions/src/query.js';
import { uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

async function inTx(fn: (tx: sql.Transaction) => Promise<void>): Promise<void> {
  const tx = new sql.Transaction(await sqlAdmin());
  await tx.begin();
  try { await fn(tx); await tx.commit(); } catch (e) { await tx.rollback(); throw e; }
}

/** New model schema with one entity `E` and the given extra columns. */
async function entityWith(cols: FieldDef[]): Promise<string> {
  const model = uniqueCode('q');
  await inTx(async (tx) => {
    await createEntityTable(tx, model, 'E');
    for (const c of cols) await addColumn(tx, model, 'E', c);
  });
  return model;
}

async function pageAll(model: string, fields: FieldDef[], orderBy: OrderBy[], pageSize: number): Promise<string[]> {
  const db = await sqlAdmin();
  const codes: string[] = [];
  let after: string | undefined;
  for (let guard = 0; guard < 100; guard++) {
    const q = buildSelect(model, 'E', fields, { filters: [], orderBy, pageSize, after }, [{}]);
    const rows = (await bindParams(db.request(), q.params).query(q.text)).recordset as Record<string, unknown>[];
    codes.push(...rows.map((r) => String(r.code)));
    if (rows.length < pageSize) return codes;
    after = cursorFor(rows[rows.length - 1], orderBy);
  }
  throw new Error('paging did not terminate');
}

describe('query layer against SQL Server', () => {
  test('pages through NULLs and duplicates exactly once', async () => {
    const grp: FieldDef = { code: 'grp', type: 'text', length: 20, mandatory: false };
    const model = await entityWith([grp]);
    const db = await sqlAdmin();
    for (let i = 0; i < 25; i++) {
      const g = i < 7 ? null : i < 16 ? 'b' : i < 21 ? 'a' : `u${i}`;
      await db.request().input('c', `M${String(i).padStart(2, '0')}`).input('g', sql.NVarChar(20), g)
        .query(`INSERT INTO [${model}].[E] (code, grp) VALUES (@c, @g)`);
    }
    for (const dir of ['asc', 'desc'] as const) {
      const expected = (await db.request().query(`SELECT code FROM [${model}].[E] ORDER BY grp ${dir}, id ASC`))
        .recordset.map((r: { code: string }) => r.code);
      const got = await pageAll(model, [...SYSTEM_FIELDS, grp], [{ field: 'grp', dir }], 4);
      expect(new Set(got).size).toBe(25);
      expect(got).toEqual(expected);
    }
  });

  test('first page returns the scoped total; later pages omit it', async () => {
    const model = await entityWith([]);
    const db = await sqlAdmin();
    for (let i = 0; i < 5; i++) {
      await db.request().input('c', `M${i}`).input('s', i < 3 ? 'EMEA' : 'APAC').query(`INSERT INTO [${model}].[E] (code, scope1) VALUES (@c, @s)`);
    }
    const run = async (after?: string) => {
      const q = buildSelect(model, 'E', SYSTEM_FIELDS, { filters: [], orderBy: [], pageSize: 2, after }, [{ scope1: 'EMEA' }]);
      const rows = (await bindParams(db.request(), q.params).query(q.text)).recordset as Record<string, unknown>[];
      const total = q.count ? Number((await bindParams(db.request(), q.params).query(q.count)).recordset[0].total) : undefined;
      return { rows, total };
    };
    const first = await run();
    expect(first.rows).toHaveLength(2);
    expect(first.total).toBe(3);
    expect((await run(cursorFor(first.rows[1], []))).total).toBeUndefined();
  });

  test('38-digit decimal round-trips exactly', async () => {
    const amt: FieldDef = { code: 'amt', type: 'decimal', precision: 38, scale: 4, mandatory: false };
    const model = await entityWith([amt]);
    const value = '1234567890123456789012345678901234.5678';
    const db = await sqlAdmin();
    const { sqlRef, param } = paramFor(amt, value);
    await db.request().input('v', param.type, param.value).query(`INSERT INTO [${model}].[E] (code, amt) VALUES ('X', ${sqlRef('v')})`);
    const back = await db.request().query(`SELECT ${selectList([amt])} FROM [${model}].[E]`);
    expect(back.recordset[0].amt).toBe(value);
    const q = buildSelect(model, 'E', [...SYSTEM_FIELDS, amt], { filters: [{ field: 'amt', op: 'eq', value }], orderBy: [], pageSize: 10 }, [{}]);
    expect((await bindParams(db.request(), q.params).query(q.text)).recordset).toHaveLength(1);
  });

  test('decimals sort and page numerically, not as their text form', async () => {
    const amt: FieldDef = { code: 'amt', type: 'decimal', precision: 18, scale: 2, mandatory: false };
    const model = await entityWith([amt]);
    const db = await sqlAdmin();
    for (const [c, v] of [['A', '1200.50'], ['B', '300.00'], ['C', '5000.00'], ['D', '45.10']]) {
      await db.request().input('c', c).input('v', sql.Decimal(18, 2), v).query(`INSERT INTO [${model}].[E] (code, amt) VALUES (@c, @v)`);
    }
    expect(await pageAll(model, [...SYSTEM_FIELDS, amt], [{ field: 'amt', dir: 'asc' }], 2)).toEqual(['D', 'B', 'A', 'C']);
    expect(await pageAll(model, [...SYSTEM_FIELDS, amt], [{ field: 'amt', dir: 'desc' }], 2)).toEqual(['C', 'A', 'B', 'D']);
  });

  test('date cursor does not repeat or skip rows in the same millisecond', async () => {
    const model = await entityWith([]);
    const db = await sqlAdmin();
    for (let i = 0; i < 6; i++) {
      await db.request().input('c', `D${i}`).query(`INSERT INTO [${model}].[E] (code, modifiedAt) VALUES (@c, '2026-01-01T00:00:00.123')`);
    }
    const got = await pageAll(model, SYSTEM_FIELDS, [{ field: 'modifiedAt', dir: 'desc' }], 4);
    expect(new Set(got).size).toBe(6);
  });

  test('addColumn with backfill makes a mandatory column on a populated table', async () => {
    const model = await entityWith([]);
    const db = await sqlAdmin();
    for (const c of ['A', 'B', 'C']) await db.request().input('c', c).query(`INSERT INTO [${model}].[E] (code) VALUES (@c)`);
    await inTx((tx) => addColumn(tx, model, 'E', { code: 'qty', type: 'int', mandatory: true }, 0));
    expect((await db.request().query(`SELECT COUNT(*) AS n FROM [${model}].[E] WHERE qty = 0`)).recordset[0].n).toBe(3);
    const col = await db.request().input('t', `${model}.E`)
      .query(`SELECT is_nullable FROM sys.columns WHERE object_id = OBJECT_ID(@t) AND name = 'qty'`);
    expect(col.recordset[0].is_nullable).toBe(false);
  });

  test('reference column gets a foreign key to the referenced code', async () => {
    const ref = await entityWith([]);
    const region: FieldDef = { code: 'region', type: 'reference', mandatory: false, reference: { modelCode: ref, entityCode: 'E' } };
    const model = await entityWith([region]);
    const db = await sqlAdmin();
    await db.request().query(`INSERT INTO [${ref}].[E] (code) VALUES ('EMEA')`);
    await db.request().query(`INSERT INTO [${model}].[E] (code, region) VALUES ('C1', 'EMEA')`);
    await expect(db.request().query(`INSERT INTO [${model}].[E] (code, region) VALUES ('C2', 'NOPE')`)).rejects.toThrow(/FOREIGN KEY/i);
  });

  test('mandatory reference column can be added (NOT NULL before its index and FK)', async () => {
    const ref = await entityWith([]);
    const region: FieldDef = { code: 'region', type: 'reference', mandatory: true, reference: { modelCode: ref, entityCode: 'E' } };
    const model = await entityWith([region]);
    const col = await (await sqlAdmin()).request().input('t', `${model}.E`)
      .query(`SELECT is_nullable FROM sys.columns WHERE object_id = OBJECT_ID(@t) AND name = 'region'`);
    expect(col.recordset[0].is_nullable).toBe(false);
  });

  test('createEntityTable rolls back with its transaction', async () => {
    const model = uniqueCode('q');
    const tx = new sql.Transaction(await sqlAdmin());
    await tx.begin();
    await createEntityTable(tx, model, 'E');
    await tx.rollback();
    const r = await (await sqlAdmin()).request().input('t', `${model}.E`).query('SELECT OBJECT_ID(@t) AS x');
    expect(r.recordset[0].x).toBeNull();
  });
});
