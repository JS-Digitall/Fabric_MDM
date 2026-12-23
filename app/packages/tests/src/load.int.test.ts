import { expect, test } from 'vitest';
import { signInAs } from './client.js';
import { grant, uniqueCode } from './db.js';
import { measureLoad, seedLoad, type LoadRow } from './load.js';

// Keeps the Fabric load test from breaking unnoticed. 600 members: two import calls, two validation batches, two export pages.
test('the load test runs at a small size', async () => {
  await grant('admin@example.com', 'administrator');
  const admin = await signInAs('admin@example.com');
  const email = 'loadscoped@example.com';
  const o = { modelCode: uniqueCode('load'), members: 600, runs: 2, scoped: { email, signIn: () => signInAs(email) } };
  const rows: LoadRow[] = [];
  await seedLoad(admin, o);
  await measureLoad(admin, o, rows);
  const count = (step: string) => rows.find((r) => r.step === step)?.count;
  expect(count('validate all')).toBe(600);
  expect(count('publish entity')).toBe(540); // every tenth member is a draft
  expect(count('expand hierarchy node')).toBe(50); // one page of region R1's 60 members
  expect(count('full hierarchy export')).toBe(610); // 600 members and 10 regions
  expect(count('commit')).toBe(3); // item, region, hierarchy
  expect(rows.map((r) => r.step)).toContain('scoped first page');
}, 180_000);
