// SPIKE S1 (throwaway): can writes be forced through a Function that applies our own role table?
import { beforeAll, expect, test } from 'vitest';
import { signInAs } from './client.js';

const run = Date.now().toString(36);

beforeAll(async () => {
  const admin = await signInAs('admin@example.com');
  const existing = await admin.data.SpikeRoleAssignment.select(['id']).execute();
  if (existing.length > 0) return;
  await admin.data.SpikeRoleAssignment.create({ userEmail: 'steward@example.com', role: 'steward', scope1: 'EMEA' });
  await admin.data.SpikeRoleAssignment.create({ userEmail: 'reader@example.com', role: 'readonly' });
});

test('steward saves in own scope via function', async () => {
  const c = await signInAs('steward@example.com');
  expect(await c.functions.spikeSaveMember.invoke({ code: `C1-${run}`, txt01: 'x', scope1: 'EMEA' })).toEqual({ ok: true });
});

test('steward blocked outside scope via function', async () => {
  const c = await signInAs('steward@example.com');
  expect((await c.functions.spikeSaveMember.invoke({ code: `C2-${run}`, txt01: 'x', scope1: 'APAC' })).ok).toBe(false);
});

test('readonly blocked via function', async () => {
  const c = await signInAs('reader@example.com');
  expect((await c.functions.spikeSaveMember.invoke({ code: `C3-${run}`, txt01: 'x', scope1: 'EMEA' })).ok).toBe(false);
});

test('direct GraphQL create is rejected even for steward', async () => {
  const c = await signInAs('steward@example.com');
  await expect(
    c.data.SpikeMember.create({ code: `C4-${run}`, txt01: 'x', scope1: 'EMEA', writeGuard: 'guess' }),
  ).rejects.toThrow();
});

test('steward cannot read the guard value back', async () => {
  const c = await signInAs('steward@example.com');
  await expect(c.data.SpikeMember.select(['id', 'writeGuard']).execute()).rejects.toThrow();
});
