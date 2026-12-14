import { beforeAll, describe, expect, test } from 'vitest';
import type { MemberQuery, Result } from '@rayfin-app/shared';
import { fabricEnabled, signInFabric, type FabricClient } from './client.js';

// The release 1.1 exit check: queryMembers latency at 100k members. Skipped unless MDM_LOAD_MEMBERS is set.
// Run on a production-like test environment only. It leaves model load_<date> behind, like the verify suite.
const N = Number(process.env.MDM_LOAD_MEMBERS ?? 0);
const CAPACITY = process.env.MDM_CAPACITY ?? '(not given)';
const RUNS = 20;
const P95_MS = 2000;
const ok = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.errors)}`);
  return r.value;
};
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.ceil((p / 100) * xs.length) - 1]!;

describe.skipIf(!fabricEnabled || N <= 0)('Fabric load test', () => {
  let c: FabricClient;
  const m = `load_${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`;
  const item = { modelCode: m, entityCode: 'item' };
  const col = (code: string, dataType: 'text' | 'int' | 'decimal' | 'date' | 'reference', extra = {}) =>
    ({ code, name: code, dataType, length: dataType === 'text' ? 50 : null, mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...extra });
  const results: Array<{ query: string; p50: number; p95: number }> = [];

  const measure = async (name: string, fn: () => Promise<unknown>) => {
    const ms: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const t = performance.now();
      await fn();
      ms.push(performance.now() - t);
    }
    const row = { query: name, p50: Math.round(pct(ms, 50)), p95: Math.round(pct(ms, 95)) };
    results.push(row);
  };
  const q = (extra: Partial<MemberQuery> = {}): MemberQuery => ({ ...item, filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 50, ...extra });

  beforeAll(async () => {
    c = await signInFabric();
    ok(await c.functions.createModel.invoke({ input: { code: m, name: 'Load test' } }));
    ok(await c.functions.createEntity.invoke({ input: { modelCode: m, code: 'region', name: 'Region', isReference: true } }));
    ok(await c.functions.createEntity.invoke({ input: { modelCode: m, code: 'item', name: 'Item', isReference: false } }));
    const attrs = [
      col('label', 'text'), col('qty', 'int'), col('price', 'decimal', { length: null, precision: 18, scale: 2 }), col('since', 'date'),
      col('region', 'reference', { reference: { modelCode: m, entityCode: 'region' } }),
    ];
    for (const attribute of attrs) ok(await c.functions.addAttribute.invoke({ input: { ...item, attribute } }));
    for (let r = 0; r < 10; r++) ok(await c.functions.createMember.invoke({ input: { modelCode: m, entityCode: 'region', code: `R${r}`, name: `Region ${r}`, values: {} } }));
    // updateMembers only edits existing members, so the seed goes through importMembers (also 500 rows per call).
    for (let i = 0; i < N; i += 500) {
      const rows = Array.from({ length: Math.min(500, N - i) }, (_, j) => {
        const n = i + j;
        return { code: `M${String(n).padStart(7, '0')}`, name: `Member ${n}`, expectedVersion: null,
          values: { label: `label ${n}`, qty: n % 997, price: `${n % 10000}.50`, since: '2026-01-15', region: `R${n % 10}` } };
      });
      ok(await c.functions.importMembers.invoke({ input: { ...item, rows } }));
    }
  }, 6 * 60 * 60_000);

  test('latency of queryMembers and previewImport', async () => {
    try {
      await measure('first page', () => c.functions.queryMembers.invoke({ input: q() }));
      await measure('search "M00047" (prefix)', () => c.functions.queryMembers.invoke({ input: q({ search: 'M00047' }) }));
      await measure('search "*4711" (anywhere)', () => c.functions.queryMembers.invoke({ input: q({ search: '*4711' }) }));
      await measure('status filter', () => c.functions.queryMembers.invoke({ input: q({ filters: [{ field: 'status', op: 'eq', value: 'draft' }] }) }));

      // A scoped caller needs its own identity: a second Entra token for an account the test may grant a scope to.
      const scopedToken = process.env.MDM_SCOPED_ENTRA_TOKEN;
      const scopedEmail = process.env.MDM_SCOPED_EMAIL;
      if (scopedToken && scopedEmail) {
        ok(await c.functions.setScopeAttrs.invoke({ input: { ...item, scopeAttrs: ['region', null, null] } }));
        ok(await c.functions.grantAccess.invoke({ input: { userEmail: scopedEmail, role: 'readonly', modelCode: m, entityCode: null, scopes: ['R1', null, null] } }));
        const admin = process.env.MDM_ENTRA_TOKEN;
        process.env.MDM_ENTRA_TOKEN = scopedToken;
        let scoped: FabricClient;
        try { scoped = await signInFabric(); } finally { if (admin === undefined) delete process.env.MDM_ENTRA_TOKEN; else process.env.MDM_ENTRA_TOKEN = admin; }
        await measure('scoped first page', () => scoped.functions.queryMembers.invoke({ input: q() }));
      }

      // previewImport of 500 rows, measured with duplicate rules saved so the prefilter path runs. Printed, not asserted.
      const rows = Array.from({ length: 500 }, (_, j) => ({ code: `P${j}`, name: `Member ${j}`, values: { label: `label ${j}`, qty: j, price: '1.00', since: '2026-01-15', region: 'R1' } }));
      const preview = async () => ok(await c.functions.previewImport.invoke({ input: { ...item, rows } }));
      ok(await c.functions.saveDuplicateRule.invoke({ input: { ...item, name: 'exact label', fields: [{ field: 'label', method: 'exact' }] } }));
      await measure('previewImport 500 rows (exact rule)', preview);
      ok(await c.functions.saveDuplicateRule.invoke({ input: { ...item, name: 'similar name', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.85 }] } }));
      await measure('previewImport 500 rows (exact + similar-name rules)', preview);
    } finally {
      console.table(results.map((r) => ({ ...r, members: N, capacity: CAPACITY })));
    }
    for (const r of results.filter((x) => !x.query.startsWith('previewImport'))) expect(r.p95, `${r.query} p95`).toBeLessThanOrEqual(P95_MS);
  }, 60 * 60_000);
});
