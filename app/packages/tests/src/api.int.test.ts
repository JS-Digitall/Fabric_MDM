import { beforeAll, expect, test } from 'vitest';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';

// Patterns promised to outside callers in docs/api.md (B-24/25, B-32).
let m: string;
let steward: TestClient;
const ref = () => ({ modelCode: m, entityCode: 'Supplier' });

beforeAll(async () => {
  m = uniqueCode('api');
  await grant('admin@example.com', 'administrator');
  const admin = await signInAs('admin@example.com');
  expect((await admin.functions.createModel.invoke({ input: { code: m, name: 'API' } })).ok).toBe(true);
  expect((await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Supplier', name: 'Supplier', isReference: false } })).ok).toBe(true);
  expect((await admin.functions.addAttribute.invoke({ input: { ...ref(), attribute: {
    code: 'city', name: 'City', dataType: 'text', length: 50, mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null,
  } as never } })).ok).toBe(true);
  await grant('steward.api@example.com', 'steward', { model: m });
  steward = await signInAs('steward.api@example.com');
});

test('incremental read: members changed after a modifiedAt watermark', async () => {
  for (const code of ['S1', 'S2']) expect((await steward.functions.createMember.invoke({ input: { ...ref(), code, values: { city: 'Basel' } } })).ok).toBe(true);
  const all = await steward.functions.queryMembers.invoke({ input: { ...ref(), filters: [], orderBy: [{ field: 'modifiedAt', dir: 'asc' }], pageSize: 500 } });
  const watermark = all.rows.at(-1)!.modifiedAt;
  await new Promise((r) => setTimeout(r, 50));
  expect((await steward.functions.updateMember.invoke({ input: { ...ref(), code: 'S1', expectedVersion: 1, values: { city: 'Bern' } } })).ok).toBe(true);
  const changed = await steward.functions.queryMembers.invoke({ input: {
    ...ref(), filters: [{ field: 'modifiedAt', op: 'gt', value: watermark }], orderBy: [{ field: 'modifiedAt', dir: 'asc' }], pageSize: 500,
  } });
  expect(changed.rows.map((r) => [r.code, r.values.city])).toEqual([['S1', 'Bern']]);
});
