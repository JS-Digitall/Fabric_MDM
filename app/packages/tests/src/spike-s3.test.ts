// SPIKE S3 (throwaway): grid read/save path through Functions. Needs s2b.Customer (spike-s2b runs first).
import { expect, test } from 'vitest';
import { signInAs } from './client.js';
import { sqlAdmin } from './sql.js';

test('grid query returns only rows in the steward scope', async () => {
  const c = await signInAs('steward@example.com');
  const page = await c.functions.spikeQuery.invoke({
    req: { filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 50 },
  });
  expect(page.rows).toHaveLength(50);
  expect(page.rows.every((r) => r.scope1 === 'EMEA')).toBe(true);
  expect(page.nextCursor).toBeTruthy();
});

test('saves 500 edited rows in one batch under 5s', async () => {
  const c = await signInAs('steward@example.com');
  const stamp = Date.now().toString(36);
  const rows = Array.from({ length: 500 }, (_, i) => ({ code: `C${i * 2 + 1}`, values: { txt01: `edit-${stamp}` } }));
  const t0 = performance.now();
  const res = await c.functions.spikeSaveBatch.invoke({ rows });
  const ms = performance.now() - t0;
  console.log(`S3 batch save 500 rows: ${ms.toFixed(0)} ms`);
  expect(res).toEqual({ saved: 500 });
  expect(ms).toBeLessThan(5000);
  const r = await (await sqlAdmin()).request().input('v', `edit-${stamp}`)
    .query('SELECT COUNT(*) AS n FROM s2b.Customer WHERE txt01 = @v');
  expect(r.recordset[0].n).toBe(500);
});

test('batch save refuses non-editable columns and out-of-scope rows', async () => {
  const c = await signInAs('steward@example.com');
  await expect(c.functions.spikeSaveBatch.invoke({ rows: [{ code: 'C1', values: { status: 'retired' } }] })).rejects.toThrow();
  expect(await c.functions.spikeSaveBatch.invoke({ rows: [{ code: 'C2', values: { txt01: 'nope' } }] })).toEqual({ saved: 0 });
});
