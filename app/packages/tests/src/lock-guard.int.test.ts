import sql from 'mssql';
import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, Result } from '@rayfin-app/shared';
import { assertOpen } from '../../functions/src/mdm/member-core.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlApp } from './sql.js';

let m: string;
let modelAdmin: TestClient;
let steward: TestClient;
let requestor: TestClient;
let approver: TestClient;
let pending: string; // R1 update, decided after unlock
let forAdmin: string; // R2 update, approved by the model administrator while locked
let toWithdraw: string; // R9 create
let toReject: string; // R8 create, rejected by a non-admin approver while locked

const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
};
const item = (code: string) => ({ modelCode: m, entityCode: 'Item', code });
const req = (code: string) => ({ modelCode: m, entityCode: 'Req', code });
const version = async (c: TestClient, code: string, entityCode = 'Item') =>
  (await c.functions.getMember.invoke({ input: { modelCode: m, entityCode, code } }))!.version;
const LOCKED = ['null:locked'];
const lock = async () => value(await modelAdmin.functions.lockModel.invoke({ input: { modelCode: m } }));
const unlock = async () => value(await modelAdmin.functions.unlockModel.invoke({ input: { modelCode: m } }));

beforeAll(async () => {
  m = uniqueCode('lg');
  await grant('admin@example.com', 'administrator');
  const admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: m } }));
  for (const e of ['Item', 'Req']) value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } }));
  for (const code of ['I1', 'I2', 'I3', 'I4', 'I5']) value(await admin.functions.createMember.invoke({ input: { ...item(code), name: `${code} v1`, values: {} } }));
  value(await admin.functions.updateMember.invoke({ input: { ...item('I1'), expectedVersion: 1, name: 'I1 v2', values: {} } }));
  for (const code of ['R1', 'R2']) value(await admin.functions.createMember.invoke({ input: { ...req(code), name: `${code} v1`, values: {} } }));
  value(await admin.functions.setEditMode.invoke({ input: { modelCode: m, entityCode: 'Req', editMode: 'approval' } }));
  await grant('lgadmin@example.com', 'administrator', { model: m });
  await grant('lgsteward@example.com', 'steward', { model: m });
  await grant('lgrequestor@example.com', 'requestor', { model: m });
  await grant('lgapprover@example.com', 'approver', { model: m });
  modelAdmin = await signInAs('lgadmin@example.com');
  steward = await signInAs('lgsteward@example.com');
  requestor = await signInAs('lgrequestor@example.com');
  approver = await signInAs('lgapprover@example.com');
  const submit = async (code: string, kind: 'create' | 'update', extra: object) =>
    value(await requestor.functions.submitChangeRequest.invoke({ input: { ...req(code), kind, ...extra } })).id;
  pending = await submit('R1', 'update', { baseVersion: 1, name: 'R1 v2' });
  forAdmin = await submit('R2', 'update', { baseVersion: 1, name: 'R2 v2' });
  toWithdraw = await submit('R9', 'create', { name: 'R9' });
  toReject = await submit('R8', 'create', { name: 'R8' });
});

describe('while a model is locked', () => {
  beforeAll(lock);

  test('a steward is refused on every direct write path', async () => {
    const r = await steward.functions.createMember.invoke({ input: { ...item('N1'), name: 'new', values: {} } });
    expect(errorsOf(r)).toEqual(LOCKED);
    expect(r.ok ? '' : r.errors[0].message).toMatch(new RegExp(`^Model ${m} is locked by lgadmin@example.com since \\d{4}-`));
    expect(r.ok ? {} : r.errors[0].params).toMatchObject({ model: m, by: 'lgadmin@example.com' });

    expect(errorsOf(await steward.functions.updateMember.invoke({ input: { ...item('I2'), expectedVersion: 1, name: 'x', values: {} } }))).toEqual(LOCKED);
    const batch = value(await steward.functions.updateMembers.invoke({ input: { modelCode: m, entityCode: 'Item', channel: 'grid', rows: [
      { code: 'I2', expectedVersion: 1, name: 'x' }, { code: 'I3', expectedVersion: 1, name: 'y' },
    ] } }));
    expect(batch.map((b) => (b.ok ? 'saved' : errorsOf({ ok: false, errors: b.errors }).join()))).toEqual(['null:locked', 'null:locked']);
    expect(errorsOf(await steward.functions.setMemberStatus.invoke({ input: { ...item('I2'), expectedVersion: 1, status: 'active' } }))).toEqual(LOCKED);
    const imp = value(await steward.functions.importMembers.invoke({ input: { modelCode: m, entityCode: 'Item', rows: [
      { code: 'N2', name: 'new', values: {}, expectedVersion: null }, { code: 'I3', name: 'z', values: {}, expectedVersion: 1 },
    ] } }));
    expect(imp.rows.map((x) => (x.ok ? x.action : x.errors.map((e) => e.code).join()))).toEqual(['locked', 'locked']);
    expect(errorsOf(await steward.functions.rollbackMember.invoke({ input: { ...item('I1'), toVersion: 1, expectedVersion: 2 } }))).toEqual(LOCKED);

    expect(await steward.functions.getMember.invoke({ input: item('N1') })).toBeNull();
    expect(await version(steward, 'I2')).toBe(1);
    expect((await steward.functions.queryMembers.invoke({ input: { modelCode: m, entityCode: 'Item', filters: [], orderBy: [], pageSize: 50 } })).rows.map((x) => x.name).sort())
      .toEqual(['I1 v2', 'I2 v1', 'I3 v1', 'I4 v1', 'I5 v1']);
  });

  test('change requests: submit, update and approve are refused; the request stays open; reject, withdraw and comments still work', async () => {
    expect(errorsOf(await requestor.functions.submitChangeRequest.invoke({ input: { ...req('R3'), kind: 'create', name: 'R3' } }))).toEqual(LOCKED);
    expect(errorsOf(await requestor.functions.submitChangeRequests.invoke({ input: { modelCode: m, entityCode: 'Req', rows: [{ code: 'R1', expectedVersion: 1, name: 'z' }] } })
      .then((r) => (r.ok ? { ok: false as const, errors: r.value.flatMap((x) => (x.ok ? [] : x.errors)) } : r)))).toEqual(LOCKED);
    expect(errorsOf(await requestor.functions.updateChangeRequest.invoke({ input: { id: pending, expectedRevision: 1, name: 'R1 v3' } }))).toEqual(LOCKED);
    expect(errorsOf(await approver.functions.decideChangeRequest.invoke({ input: { id: pending, expectedRevision: 1, decision: 'approve' } }))).toEqual(LOCKED);
    const open = await approver.functions.getChangeRequest.invoke({ input: { id: pending } });
    expect(open).toMatchObject({ state: 'pending', revision: 1 });

    expect(value(await requestor.functions.addChangeRequestComment.invoke({ input: { id: pending, body: 'waiting for unlock' } })).body).toBe('waiting for unlock');
    expect(value(await approver.functions.decideChangeRequest.invoke({ input: { id: toReject, expectedRevision: 1, decision: 'reject', comment: 'not now' } })).state)
      .toBe('rejected');
    expect(value(await requestor.functions.withdrawChangeRequest.invoke({ input: { id: toWithdraw, expectedRevision: 1 } })).state).toBe('withdrawn');
  });

  test('a model administrator still writes, imports and approves', async () => {
    value(await modelAdmin.functions.createMember.invoke({ input: { ...item('A1'), name: 'by admin', values: {} } }));
    value(await modelAdmin.functions.updateMember.invoke({ input: { ...item('I4'), expectedVersion: 1, name: 'I4 v2', values: {} } }));
    const imp = value(await modelAdmin.functions.importMembers.invoke({ input: { modelCode: m, entityCode: 'Item', rows: [
      { code: 'A2', name: 'imported', values: {}, expectedVersion: null },
    ] } }));
    expect(imp.rows).toEqual([{ code: 'A2', ok: true, action: 'created' }]);
    expect(value(await modelAdmin.functions.decideChangeRequest.invoke({ input: { id: forAdmin, expectedRevision: 1, decision: 'approve' } })).state).toBe('approved');
    expect(await version(modelAdmin, 'R2', 'Req')).toBe(2);
  });

  test('after unlock the open request is approved as usual', async () => {
    await unlock();
    expect(value(await approver.functions.decideChangeRequest.invoke({ input: { id: pending, expectedRevision: 1, decision: 'approve' } })).state).toBe('approved');
    expect(await version(steward, 'R1', 'Req')).toBe(2);
  });
});

describe('a write racing a lock', () => {
  test('the write that took the model row first commits; the lock waits for it; later writes are refused', async () => {
    const app = await sqlApp();
    const tx = new sql.Transaction(app);
    await tx.begin();
    let locking: Promise<unknown> | undefined;
    try {
      await assertOpen(tx, m, { email: 'lgsteward@example.com', userId: 'race', assignments: [] });
      await tx.request().query(`UPDATE [${m}].[Item] SET name = 'raced' WHERE code = 'I5'`);
      locking = modelAdmin.functions.lockModel.invoke({ input: { modelCode: m } });
      let settled = false;
      const done = () => { settled = true; };
      locking.then(done, done);
      // lockModel cannot finish while we hold the model row; unguarded, it would finish well within this wait.
      await new Promise((r) => setTimeout(r, 2000));
      expect(settled).toBe(false);
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => undefined);
      throw e;
    }
    expect(value(await (locking as Promise<Result<{ by: string }>>)).by).toBe('lgadmin@example.com');
    expect((await modelAdmin.functions.getMember.invoke({ input: item('I5') }))?.name).toBe('raced');
    expect(errorsOf(await steward.functions.updateMember.invoke({ input: { ...item('I5'), expectedVersion: 1, name: 'after', values: {} } }))).toEqual(LOCKED);
    await unlock();
  });
});

describe('writes on an open model', () => {
  test('two write transactions hold the guard at once: the second commits while the first is still open', async () => {
    const app = await sqlApp();
    const stewardRoles = { email: 'lgsteward@example.com', userId: 'race', assignments: [] };
    const a = new sql.Transaction(app);
    const b = new sql.Transaction(app);
    await a.begin();
    try {
      await assertOpen(a, m, stewardRoles);
      await b.begin();
      try {
        await assertOpen(b, m, stewardRoles);
        await b.request().query(`UPDATE [${m}].[Item] SET name = 'parallel' WHERE code = 'I3'`);
        await b.commit();
      } catch (e) {
        await b.rollback().catch(() => undefined);
        throw e;
      }
    } finally {
      await a.commit();
    }
    expect((await steward.functions.getMember.invoke({ input: item('I3') }))?.name).toBe('parallel');
  });
});

describe('the model-row guard covers only its own model', () => {
  let other: string;
  const stewardRoles = { email: 'lgsteward@example.com', userId: 'race', assignments: [] };
  beforeAll(async () => {
    other = uniqueCode('lgb');
    const admin = await signInAs('admin@example.com');
    value(await admin.functions.createModel.invoke({ input: { code: other, name: other } }));
  });

  test('an open write guard on model B does not hold up lockModel on model A', async () => {
    const tx = new sql.Transaction(await sqlApp());
    await tx.begin();
    try {
      await assertOpen(tx, other, stewardRoles);
      const started = Date.now();
      const locking = modelAdmin.functions.lockModel.invoke({ input: { modelCode: m } });
      const winner = await Promise.race([locking.then(() => 'locked'), new Promise((r) => setTimeout(() => r('blocked'), 3000))]);
      expect(winner).toBe('locked');
      expect(Date.now() - started).toBeLessThan(3000);
      value(await locking);
    } finally {
      await tx.commit();
    }
    await unlock();
  });

  test('a commit-style UPDLOCK, HOLDLOCK and update on model A does not block a write guard on model B', async () => {
    const app = await sqlApp();
    const a = new sql.Transaction(app);
    await a.begin();
    try {
      // As commit does: take the row with UPDLOCK, HOLDLOCK, then write it (X held to the end).
      const { id } = (await a.request().input('m', sql.NVarChar(64), m).query<{ id: string }>('SELECT id FROM mdm.Model WITH (UPDLOCK, HOLDLOCK, FORCESEEK) WHERE code = @m')).recordset[0];
      await a.request().input('id', sql.UniqueIdentifier, id).query('UPDATE mdm.Model SET lockNote = lockNote WHERE id = @id');
      const b = new sql.Transaction(app);
      await b.begin();
      try {
        // Blocked on A's row, the guard would fail here instead of waiting.
        await b.request().batch('SET LOCK_TIMEOUT 1000'); // a plain batch: SET inside sp_executesql would not outlast the call
        await assertOpen(b, other, stewardRoles);
      } finally {
        await b.rollback().catch(() => undefined);
      }
    } finally {
      await a.rollback();
    }
  });
});

describe('saves waiting for a lock', () => {
  test('twelve of them leave room for readers', async () => {
    value(await steward.functions.createMember.invoke({ input: { ...item('W1'), name: 'W1 v1', values: {} } }));
    const tx = new sql.Transaction(await sqlApp());
    await tx.begin();
    let saves: Promise<Result<unknown>>[] = [];
    let waited = Infinity;
    try {
      await tx.request().query(`SELECT code FROM [${m}].[Item] WITH (UPDLOCK, HOLDLOCK) WHERE code = 'W1'`);
      saves = Array.from({ length: 12 }, (_, i) => steward.functions.updateMember.invoke({ input: { ...item('W1'), expectedVersion: 1, name: `w${i}`, values: {} } }));
      await new Promise((r) => setTimeout(r, 2000));
      const t = performance.now();
      // Give up after 10 s, so that the lock is released before the pool refuses the waiting calls.
      waited = await Promise.race([
        steward.functions.queryMembers.invoke({ input: { modelCode: m, entityCode: 'Req', filters: [], orderBy: [], pageSize: 50 } }).then(() => performance.now() - t),
        new Promise<number>((r) => setTimeout(() => r(Infinity), 10_000)),
      ]);
    } finally {
      await tx.rollback();
    }
    const saved = (await Promise.all(saves)).filter((r) => r.ok);
    expect(waited).toBeLessThan(5000);
    expect(saved).toHaveLength(1); // the others get a version conflict
  });
});
