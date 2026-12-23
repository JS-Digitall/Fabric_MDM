import { beforeAll, describe, expect, test } from 'vitest';
import { measureLoad, seedLoad, type LoadOptions, type LoadRow } from '../load.js';
import { fabricEnabled, signInFabric, type FabricClient } from './client.js';

// Latency at 100k members and whether publish and commit fit into a Function call. Skipped unless MDM_LOAD_MEMBERS is set.
// Run on a production-like test environment only. It leaves model load_<date> behind, like the verify suite.
const N = Number(process.env.MDM_LOAD_MEMBERS ?? 0);
const CAPACITY = process.env.MDM_CAPACITY ?? '(not given)';
const QUERY_P95_MS = 2000;
const FUNCTION_LIMIT_MS = 240_000;

/** A scoped caller needs its own identity: a second Entra token for an account the test may grant a scope to. */
function scopedCaller(): LoadOptions['scoped'] {
  const token = process.env.MDM_SCOPED_ENTRA_TOKEN;
  const email = process.env.MDM_SCOPED_EMAIL;
  if (!token || !email) return undefined;
  return { email, signIn: async () => {
    const admin = process.env.MDM_ENTRA_TOKEN;
    process.env.MDM_ENTRA_TOKEN = token;
    try { return await signInFabric(); } finally { if (admin === undefined) delete process.env.MDM_ENTRA_TOKEN; else process.env.MDM_ENTRA_TOKEN = admin; }
  } };
}

describe.skipIf(!fabricEnabled || N <= 0)('Fabric load test', () => {
  let c: FabricClient;
  const o: LoadOptions = { modelCode: `load_${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`, members: N, runs: 20, scoped: scopedCaller() };

  beforeAll(async () => {
    c = await signInFabric();
    await seedLoad(c, o);
  }, 6 * 60 * 60_000);

  test('queries, import preview, validation, hierarchies, publish and commit', async () => {
    const rows: LoadRow[] = [];
    try {
      await measureLoad(c, o, rows);
    } finally {
      console.table(rows.map((r) => ({ ...r, members: N, capacity: CAPACITY })));
    }
    const p95 = (step: string) => rows.find((r) => r.step === step)?.p95;
    for (const r of rows.filter((x) => /page$|^search|^status/.test(x.step))) expect(r.p95, `${r.step} p95`).toBeLessThanOrEqual(QUERY_P95_MS);
    for (const step of ['publish entity', 'commit']) expect(p95(step), step).toBeLessThan(FUNCTION_LIMIT_MS);
  }, 3 * 60 * 60_000);
});
