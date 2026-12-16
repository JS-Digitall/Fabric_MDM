import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let modelAdmin: TestClient;
let entityAdmin: TestClient;
let steward: TestClient;

const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
};
const lockOf = async (c: TestClient) => (await c.functions.getCatalog.invoke({ input: {} })).models.find((x) => x.code === m)?.lock;

beforeAll(async () => {
  m = uniqueCode('lck');
  await grant('admin@example.com', 'administrator');
  const admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: m } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Item', name: 'Item', isReference: false } }));
  await grant('ladmin@example.com', 'administrator', { model: m });
  await grant('leadmin@example.com', 'administrator', { model: m, entity: 'Item' });
  await grant('lsteward@example.com', 'steward', { model: m });
  modelAdmin = await signInAs('ladmin@example.com');
  entityAdmin = await signInAs('leadmin@example.com');
  steward = await signInAs('lsteward@example.com');
});

describe('lock and unlock', () => {
  test('a model administrator locks with a note, every reader sees it, then unlocks', async () => {
    expect(await lockOf(modelAdmin)).toBeNull();
    const lock = value(await modelAdmin.functions.lockModel.invoke({ input: { modelCode: m, note: '  Period end  ' } }));
    expect(lock).toMatchObject({ by: 'ladmin@example.com', note: 'Period end' });
    expect(Date.now() - Date.parse(lock.at)).toBeLessThan(60_000);
    for (const c of [modelAdmin, entityAdmin, steward]) expect(await lockOf(c)).toEqual(lock);

    const again = await modelAdmin.functions.lockModel.invoke({ input: { modelCode: m } });
    expect(errorsOf(again)).toEqual(['modelCode:invalid']);
    expect(again.ok ? '' : again.errors[0].message).toMatch(/already locked/);

    value(await modelAdmin.functions.unlockModel.invoke({ input: { modelCode: m } }));
    expect(await lockOf(steward)).toBeNull();
    expect(errorsOf(await modelAdmin.functions.unlockModel.invoke({ input: { modelCode: m } }))).toEqual(['modelCode:invalid']);

    const db = await sqlAdmin();
    const log = (await db.request().input('m', m).query<{ action: string; byEmail: string; entityCode: string | null; before: string; after: string }>(
      "SELECT action, byEmail, entityCode, [before], [after] FROM mdm.SecurityLog WHERE action IN ('lock','unlock') AND modelCode = @m ORDER BY id")).recordset;
    expect(log.map((r) => [r.action, r.byEmail, r.entityCode, JSON.parse(r.before)?.note ?? null, JSON.parse(r.after)?.note ?? null])).toEqual([
      ['lock', 'ladmin@example.com', null, null, 'Period end'], ['unlock', 'ladmin@example.com', null, 'Period end', null],
    ]);
    const events = (await db.request().input('m', m).query<{ kind: string; entityCode: string; actorEmail: string }>(
      "SELECT kind, entityCode, actorEmail FROM mdm.Outbox WHERE modelCode = @m AND kind LIKE 'model.%' ORDER BY id")).recordset;
    expect(events).toEqual([
      { kind: 'model.locked', entityCode: '', actorEmail: 'ladmin@example.com' },
      { kind: 'model.unlocked', entityCode: '', actorEmail: 'ladmin@example.com' },
    ]);
  });

  test('a lock without a note, and a note too long', async () => {
    expect(errorsOf(await modelAdmin.functions.lockModel.invoke({ input: { modelCode: m, note: 'x'.repeat(501) } }))).toEqual(['note:invalid']);
    expect(value(await modelAdmin.functions.lockModel.invoke({ input: { modelCode: m } })).note).toBeNull();
    value(await modelAdmin.functions.unlockModel.invoke({ input: { modelCode: m } }));
  });

  test('an unknown model is a field error', async () => {
    const admin = await signInAs('admin@example.com');
    expect(errorsOf(await admin.functions.lockModel.invoke({ input: { modelCode: 'nope_lck' } }))).toEqual(['modelCode:invalid']);
  });

  test('an entity-only administrator and a steward are forbidden', async () => {
    for (const c of [entityAdmin, steward]) {
      await expect(c.functions.lockModel.invoke({ input: { modelCode: m } })).rejects.toThrow(/forbidden/i);
      await expect(c.functions.unlockModel.invoke({ input: { modelCode: m } })).rejects.toThrow(/forbidden/i);
    }
    expect(await lockOf(modelAdmin)).toBeNull();
  });
});
