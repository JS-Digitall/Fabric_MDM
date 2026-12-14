import sql from 'mssql';
import { beforeAll, expect, test } from 'vitest';
import type { Result } from '@rayfin-app/shared';
import { emit } from '../../functions/src/mdm/outbox.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

const m = uniqueCode('ob');
let admin: TestClient;
let steward: TestClient;
let requestor: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.field}:${e.code}`).join());
  return r.value;
};
interface Ev { id: number; kind: string; entityCode: string; memberCode: string | null; changeRequestId: string | null; version: number | null; actorEmail: string | null; channel: string | null; state: string }
async function events(where = '1 = 1'): Promise<Ev[]> {
  const r = await (await sqlAdmin()).request().input('m', m)
    .query<Ev>(`SELECT id, kind, entityCode, memberCode, CAST(changeRequestId AS nvarchar(36)) AS changeRequestId, version, actorEmail, channel, state
                FROM mdm.Outbox WHERE modelCode = @m AND ${where} ORDER BY id`);
  return r.recordset;
}
const create = (c: TestClient, code: string, entityCode = 'Item') =>
  c.functions.createMember.invoke({ input: { modelCode: m, entityCode, code, values: { color: 'red' } } });

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: 'Outbox' } }));
  for (const e of ['Item', 'Gated']) {
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } }));
    value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: e, attribute: attr({ code: 'color', dataType: 'text', length: 20 }) } }));
  }
  for (const g of ['G1', 'G2', 'G3', 'G4']) value(await create(admin, g, 'Gated'));
  value(await admin.functions.setEditMode.invoke({ input: { modelCode: m, entityCode: 'Gated', editMode: 'approval' } }));
  await grant('steward.ob@example.com', 'steward', { model: m });
  await grant('requestor.ob@example.com', 'requestor', { model: m });
  steward = await signInAs('steward.ob@example.com');
  requestor = await signInAs('requestor.ob@example.com');
});

test('creating and editing a member writes member.changed with its version', async () => {
  value(await create(steward, 'M1'));
  value(await steward.functions.updateMember.invoke({ input: { modelCode: m, entityCode: 'Item', code: 'M1', expectedVersion: 1, values: { color: 'blue' } } }));
  const got = await events(`memberCode = 'M1'`);
  expect(got.map((e) => [e.kind, e.version, e.actorEmail, e.state])).toEqual([
    ['member.changed', 1, 'steward.ob@example.com', 'pending'],
    ['member.changed', 2, 'steward.ob@example.com', 'pending'],
  ]);
});

test('submit, edit, comment, approve a request writes four request events', async () => {
  const submitted = value(await requestor.functions.submitChangeRequest.invoke({
    input: { modelCode: m, entityCode: 'Gated', code: 'G1', kind: 'update', baseVersion: 1, values: { color: 'green' } } }));
  value(await requestor.functions.updateChangeRequest.invoke({ input: { id: submitted.id, expectedRevision: 1, values: { color: 'teal' } } }));
  value(await admin.functions.addChangeRequestComment.invoke({ input: { id: submitted.id, body: 'looks fine' } }));
  value(await admin.functions.decideChangeRequest.invoke({ input: { id: submitted.id, expectedRevision: 2, decision: 'approve' } }));
  const got = await events(`changeRequestId = '${submitted.id}'`);
  expect(got.filter((e) => e.kind.startsWith('request.')).map((e) => [e.kind, e.memberCode, e.actorEmail])).toEqual([
    ['request.submitted', 'G1', 'requestor.ob@example.com'],
    ['request.updated', 'G1', 'requestor.ob@example.com'],
    ['request.commented', 'G1', 'admin@example.com'],
    ['request.decided', 'G1', 'admin@example.com'],
  ]);
  expect(got.filter((e) => e.kind === 'member.changed').map((e) => [e.memberCode, e.version])).toEqual([['G1', 2]]);
});

test('withdraw writes request.withdrawn', async () => {
  const r = value(await requestor.functions.submitChangeRequest.invoke({
    input: { modelCode: m, entityCode: 'Gated', code: 'G1', kind: 'update', baseVersion: 2, values: { color: 'pink' } } }));
  value(await requestor.functions.withdrawChangeRequest.invoke({ input: { id: r.id, expectedRevision: 1 } }));
  expect((await events(`changeRequestId = '${r.id}'`)).map((e) => e.kind)).toEqual(['request.submitted', 'request.withdrawn']);
});

test('publish writes release.published with the release number', async () => {
  value(await admin.functions.publishEntity.invoke({ input: { modelCode: m, entityCode: 'Item' } }));
  const got = await events(`kind = 'release.published'`);
  expect(got.map((e) => [e.entityCode, e.version, e.memberCode, e.actorEmail])).toEqual([['Item', 1, null, 'admin@example.com']]);
});

test('import of 3 rows writes 3 member.changed', async () => {
  const rows = ['I1', 'I2', 'I3'].map((code) => ({ code, values: { color: 'red' }, expectedVersion: null }));
  value(await steward.functions.importMembers.invoke({ input: { modelCode: m, entityCode: 'Item', rows } }));
  const got = await events(`memberCode LIKE 'I_'`);
  expect(got.map((e) => [e.memberCode, e.kind, e.channel])).toEqual([
    ['I1', 'member.changed', 'import'], ['I2', 'member.changed', 'import'], ['I3', 'member.changed', 'import'],
  ]);
});

test('no event when the transaction rolls back', async () => {
  const before = (await events()).length;
  const tx = new sql.Transaction(await sqlApp());
  await tx.begin();
  await emit(tx, { kind: 'member.changed', modelCode: m, entityCode: 'Item', actorEmail: null });
  await tx.rollback();
  expect((await events()).length).toBe(before);
});

test('no event when an update is refused', async () => {
  value(await create(steward, 'S1'));
  const before = (await events()).length;
  const r = await steward.functions.updateMember.invoke({ input: { modelCode: m, entityCode: 'Item', code: 'S1', expectedVersion: 7, values: { color: 'x' } } });
  expect(r.ok).toBe(false);
  expect((await events()).length).toBe(before);
});

test('events carry no attribute values', async () => {
  const cols = (await (await sqlAdmin()).request().query<{ name: string }>(
    `SELECT name FROM sys.columns WHERE object_id = OBJECT_ID('mdm.Outbox')`)).recordset.map((c) => c.name);
  expect(cols).not.toContain('values');
  expect(cols).not.toContain('payload');
});

const actionIds = async (requestIds: string[], kinds: string[]) => (await (await sqlAdmin()).request().input('m', m)
  .query<{ kind: string; a: string | null }>(`SELECT kind, CAST(actionId AS nvarchar(36)) AS a FROM mdm.Outbox
    WHERE modelCode = @m AND kind IN (${kinds.map((k) => `'${k}'`).join()})
      AND CAST(changeRequestId AS nvarchar(36)) IN (${requestIds.map((r) => `'${r}'`).join()}) ORDER BY id`)).recordset;

test('a grid save and a bulk decision each share one action id; single actions have none', async () => {
  const saved = value(await requestor.functions.submitChangeRequests.invoke({ input: { modelCode: m, entityCode: 'Gated', channel: 'grid',
    rows: [{ code: 'G2', expectedVersion: 1, values: { color: 'a' } }, { code: 'G3', expectedVersion: 1, values: { color: 'b' } }] } }));
  const ids = saved.map((r) => { if (!r.ok) throw new Error('row failed'); return r.request.id; });
  const submitted = await actionIds(ids, ['request.submitted']);
  expect(submitted).toHaveLength(2);
  expect(submitted[0].a).not.toBeNull();
  expect(submitted[1].a).toBe(submitted[0].a);

  value(await admin.functions.decideChangeRequests.invoke({ input: { items: ids.map((id) => ({ id, expectedRevision: 1 })), decision: 'reject', comment: 'no' } }));
  const decided = await actionIds(ids, ['request.decided', 'request.commented']);
  expect(decided).toHaveLength(4);
  expect(new Set(decided.map((d) => d.a)).size).toBe(1);
  expect(decided[0].a).not.toBeNull();
  expect(decided[0].a).not.toBe(submitted[0].a);

  const single = value(await requestor.functions.submitChangeRequest.invoke({
    input: { modelCode: m, entityCode: 'Gated', code: 'G4', kind: 'update', baseVersion: 1, values: { color: 'c' } } }));
  value(await admin.functions.addChangeRequestComment.invoke({ input: { id: single.id, body: 'hm' } }));
  expect((await actionIds([single.id], ['request.submitted', 'request.commented'])).map((e) => e.a)).toEqual([null, null]);
  value(await admin.functions.decideChangeRequest.invoke({ input: { id: single.id, expectedRevision: 1, decision: 'reject', comment: 'no' } }));
  const one = await actionIds([single.id], ['request.decided', 'request.commented']);
  expect(one.slice(-2).map((e) => e.kind)).toEqual(['request.decided', 'request.commented']);
  expect(one.at(-1)!.a).not.toBeNull();
  expect(one.at(-2)!.a).toBe(one.at(-1)!.a);
});
