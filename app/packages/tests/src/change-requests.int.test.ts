import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, MdmFunctionsSchema, Result } from '@rayfin-app/shared';
import { signInAs, userId, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let requestor: TestClient;
let steward: TestClient;
let reader: TestClient;
let approverEmea: TestClient;
let approverApac: TestClient;
let approverBoth: TestClient;
let requestorBoth: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const key = (code: string, entityCode = 'Customer') => ({ modelCode: m, entityCode, code });
type SubmitInput = MdmFunctionsSchema['submitChangeRequest']['input']['input'];
const submit = (c: TestClient, input: Omit<SubmitInput, 'modelCode' | 'entityCode'>) =>
  c.functions.submitChangeRequest.invoke({ input: { modelCode: m, entityCode: 'Customer', ...input } });
const edit = (c: TestClient, code: string, values: Record<string, string>) => submit(c, { code, kind: 'update', baseVersion: 1, values });
const idOf = <T extends { id: string }>(r: Result<T>) => {
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value.id;
};
/** The open request of a member, read directly. */
async function pendingOf(code: string): Promise<{ id: string; revision: number }> {
  const r = await (await sqlAdmin()).request().input('m', m).input('c', code)
    .query<{ id: string; revision: number }>(`SELECT id, revision FROM mdm.ChangeRequest WHERE modelCode = @m AND memberCode = @c AND state = 'pending'`);
  if (!r.recordset[0]) throw new Error(`no pending request for ${code}`);
  return { id: String(r.recordset[0].id), revision: r.recordset[0].revision };
}
const decide = (c: TestClient, id: string, expectedRevision: number, decision: 'approve' | 'reject', comment?: string) =>
  c.functions.decideChangeRequest.invoke({ input: { id, expectedRevision, decision, comment } });
const approve = async (c: TestClient, code: string) => {
  const p = await pendingOf(code);
  return decide(c, p.id, p.revision, 'approve');
};
const list = (c: TestClient, input: Partial<MdmFunctionsSchema['listChangeRequests']['input']['input']> & { view: 'toDecide' | 'mine' }) =>
  c.functions.listChangeRequests.invoke({ input: { modelCode: m, ...input } });
const NO_ID = '00000000-0000-0000-0000-000000000000';

beforeAll(async () => {
  m = uniqueCode('cr');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  expect((await admin.functions.createModel.invoke({ input: { code: m, name: 'CRM' } })).ok).toBe(true);
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Region', name: 'Region', isReference: true } });
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
  const add = (a: Record<string, unknown>) => admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr(a) } });
  for (const r of [
    await add({ code: 'region', dataType: 'reference', mandatory: true, reference: { modelCode: m, entityCode: 'Region' } }),
    await add({ code: 'segment', dataType: 'text', length: 20, defaultValue: 'SMB' }),
    await add({ code: 'salary', name: 'Salary', dataType: 'decimal', precision: 18, scale: 2, isSensitive: true }),
  ]) expect(r.ok).toBe(true);
  expect((await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['region', null, null] } })).ok).toBe(true);
  await (await sqlAdmin()).request()
    .query(`INSERT INTO [${m}].[Region] (code, status) VALUES ('EMEA', 'active'), ('APAC', 'active'), ('NORTH', 'active')`);
  for (const code of ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9', 'E10', 'E11', 'B1', 'B2', 'B3']) {
    expect((await admin.functions.createMember.invoke({ input: { ...key(code), name: null, values: { region: 'EMEA' } } })).ok).toBe(true);
  }
  expect((await admin.functions.setEditMode.invoke({ input: { modelCode: m, entityCode: 'Customer', editMode: 'approval' } })).ok).toBe(true);
  await grant('requestor.emea@example.com', 'requestor', { model: m, scope1: 'EMEA' });
  await grant('steward.emea@example.com', 'steward', { model: m, scope1: 'EMEA' });
  await grant('approver.emea@example.com', 'approver', { model: m, scope1: 'EMEA' });
  await grant('approver.apac@example.com', 'approver', { model: m, scope1: 'APAC' });
  await grant('approver.both@example.com', 'approver', { model: m, scope1: 'EMEA' });
  await grant('approver.both@example.com', 'approver', { model: m, scope1: 'APAC' });
  await grant('reader@example.com', 'readonly', { model: m });
  for (const scope1 of ['EMEA', 'APAC', 'NORTH']) await grant('requestor.both@example.com', 'requestor', { model: m, scope1 });
  await grant('requestor.lost@example.com', 'requestor', { model: m, scope1: 'EMEA' });
  requestor = await signInAs('requestor.emea@example.com');
  steward = await signInAs('steward.emea@example.com');
  reader = await signInAs('reader@example.com');
  approverEmea = await signInAs('approver.emea@example.com');
  approverApac = await signInAs('approver.apac@example.com');
  approverBoth = await signInAs('approver.both@example.com');
  requestorBoth = await signInAs('requestor.both@example.com');
});

describe('submit', () => {
  test('requestor submits an update; the member is unchanged and marked pending', async () => {
    const r = await edit(requestor, 'E1', { segment: 'Big' });
    expect(r.ok && r.value).toMatchObject({
      ...key('E1'), kind: 'update', state: 'pending', revision: 1, stale: false, requestedBy: 'requestor.emea@example.com', channel: 'api', batchId: null,
    });
    const member = await requestor.functions.getMember.invoke({ input: key('E1') });
    expect(member).toMatchObject({ version: 1, values: { segment: 'SMB' }, pending: { mine: true } });
    expect(member?.pending?.requestId).toBe(r.ok && r.value.id);
  });

  test('a second open request for the member is refused', async () => {
    expect(errorsOf(await edit(steward, 'E1', { segment: 'Other' }))).toEqual(['null:pending']);
  });

  test('racing submits for one member: exactly one wins', async () => {
    const results = await Promise.all([edit(requestor, 'E9', { segment: 'One' }), edit(steward, 'E9', { segment: 'Two' })]);
    expect(results.map((r) => errorsOf(r).join()).sort()).toEqual(['', 'null:pending']);
  });

  test('requestor has the same rights as a direct save', async () => {
    expect(errorsOf(await edit(requestor, 'E2', { region: 'APAC' }))).toEqual(['region:invalid']);
    expect(errorsOf(await edit(requestor, 'E2', { salary: '10' }))).toEqual(['salary:forbiddenField']);
  });

  test('create request reserves the code but creates no member', async () => {
    expect(errorsOf(await submit(requestor, { code: 'N1', kind: 'create', name: 'New', values: { region: 'EMEA' } }))).toEqual([]);
    expect(errorsOf(await submit(requestor, { code: 'E1', kind: 'create', values: { region: 'EMEA' } }))).toEqual(['code:duplicate']);
    const again = await submit(steward, { code: 'N1', kind: 'create', values: { region: 'EMEA' } });
    expect(errorsOf(again)).toEqual(['code:duplicate']);
    expect(!again.ok && again.errors[0].message).toBe('A member with this code is already requested');
    expect(await admin.functions.getMember.invoke({ input: key('N1') })).toBeNull();
    // Only the given fields are stored; defaults (segment) come back on replay.
    const stored = await (await sqlAdmin()).request().input('m', m)
      .query<{ proposed: string }>(`SELECT proposed FROM mdm.ChangeRequest WHERE modelCode = @m AND memberCode = 'N1' AND state = 'pending'`);
    expect(JSON.parse(stored.recordset[0].proposed)).toEqual({ name: 'New', values: { region: 'EMEA' } });
  });

  test('a create without a code and an edit without baseVersion are field errors', async () => {
    expect(errorsOf(await submit(requestor, { kind: 'create', values: { region: 'EMEA' } } as never))).toEqual(['code:invalid']);
    expect(errorsOf(await submit(requestor, { code: 'E4', kind: 'update', values: { segment: 'X' } }))).toEqual(['baseVersion:invalid']);
    expect(errorsOf(await submit(requestor, { code: 'E4', kind: 'status', baseVersion: 1.5, status: 'active' }))).toEqual(['baseVersion:invalid']);
  });

  test('status request, and an invalid transition', async () => {
    const r = await submit(requestor, { code: 'E2', kind: 'status', baseVersion: 1, status: 'retired' });
    expect(r.ok && r.value).toMatchObject({ kind: 'status', state: 'pending' });
    expect(errorsOf(await submit(requestor, { code: 'E4', kind: 'status', baseVersion: 1, status: 'blocked' }))).toEqual(['status:transition']);
  });

  test('reader cannot submit', async () => {
    await expect(edit(reader, 'E4', { segment: 'X' })).rejects.toThrow(/forbidden/i);
  });

  test('a direct write by a requestor is told to submit; a caller without access is still forbidden', async () => {
    const input = { ...key('E4'), expectedVersion: 1, values: { segment: 'X' } };
    expect(errorsOf(await requestor.functions.updateMember.invoke({ input }))).toEqual(['null:approvalRequired']);
    await expect((await signInAs('nobody@example.com')).functions.updateMember.invoke({ input })).rejects.toThrow(/forbidden/i);
  });

  test('an update that changes nothing is refused', async () => {
    const r = await submit(requestor, { code: 'E2', kind: 'update', baseVersion: 1 });
    expect(errorsOf(r)).toEqual(['null:invalid']);
    expect(!r.ok && r.errors[0].message).toBe('Nothing to change');
    expect(errorsOf(await submit(requestor, { code: 'E2', kind: 'update', baseVersion: 1, values: {} }))).toEqual(['null:invalid']);
  });

  test('updateChangeRequest: requester only, at the current revision, rebased on the live version', async () => {
    const r = await edit(requestor, 'E5', { segment: 'A' });
    if (!r.ok) throw new Error(errorsOf(r).join());
    // Moves the member on, so the request is stale until updated.
    await (await sqlAdmin()).request().query(`UPDATE [${m}].[Customer] SET version = version + 1 WHERE code = 'E5'`);
    const id = r.value.id;
    const updated = await requestor.functions.updateChangeRequest.invoke({ input: { id, expectedRevision: 1, values: { segment: 'B' } } });
    expect(updated.ok && updated.value).toMatchObject({ id, revision: 2, stale: false, state: 'pending' });
    const empty = await requestor.functions.updateChangeRequest.invoke({ input: { id, expectedRevision: 2 } });
    expect(errorsOf(empty)).toEqual(['null:invalid']);
    expect(!empty.ok && empty.errors[0].message).toBe('Nothing to change');
    expect(errorsOf(await requestor.functions.updateChangeRequest.invoke({ input: { id, expectedRevision: 1, values: { segment: 'C' } } })))
      .toEqual(['null:conflict']);
    await expect(steward.functions.updateChangeRequest.invoke({ input: { id, expectedRevision: 2, values: { segment: 'C' } } }))
      .rejects.toThrow(/forbidden/i);
    await expect(requestor.functions.updateChangeRequest.invoke({ input: { id: '00000000-0000-0000-0000-000000000000', expectedRevision: 1 } }))
      .rejects.toThrow(/forbidden/i);
  });

  test('withdraw frees the member for a new request', async () => {
    const r = await edit(requestor, 'E6', { segment: 'A' });
    if (!r.ok) throw new Error(errorsOf(r).join());
    await expect(steward.functions.withdrawChangeRequest.invoke({ input: { id: r.value.id, expectedRevision: 1 } })).rejects.toThrow(/forbidden/i);
    const w = await requestor.functions.withdrawChangeRequest.invoke({ input: { id: r.value.id, expectedRevision: 1 } });
    expect(w.ok && w.value).toMatchObject({ state: 'withdrawn', decidedBy: 'requestor.emea@example.com' });
    expect(w.ok && w.value.decidedAt).toBeTruthy();
    await expect(requestor.functions.withdrawChangeRequest.invoke({ input: { id: r.value.id, expectedRevision: 1 } })).rejects.toThrow(/forbidden/i);
    expect(errorsOf(await edit(steward, 'E6', { segment: 'B' }))).toEqual([]);
  });

  test('submitChangeRequests: one request per row with a shared batchId', async () => {
    const r = await requestor.functions.submitChangeRequests.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [
      { code: 'B1', expectedVersion: 1, values: { segment: 'X' } },
      { code: 'B2', expectedVersion: 1, values: { segment: 'x'.repeat(21) } },
      { code: 'B3', expectedVersion: 1, name: 'Bee' },
    ] } });
    if (!r.ok) throw new Error(errorsOf(r).join());
    const [b1, b2, b3] = r.value;
    expect(b2).toMatchObject({ code: 'B2', ok: false, errors: [expect.objectContaining({ field: 'segment', code: 'tooLong' })] });
    if (!b1.ok || !b3.ok) throw new Error('expected B1 and B3 to be submitted');
    expect(b1.request).toMatchObject({ code: 'B1', channel: 'api', kind: 'update' });
    expect(b1.request.batchId).toBeTruthy();
    expect(b3.request.batchId).toBe(b1.request.batchId);
  });

  test('submitChangeRequests records channel grid only when the caller says so', async () => {
    const r = await requestor.functions.submitChangeRequests.invoke({ input: { modelCode: m, entityCode: 'Customer', channel: 'grid', rows: [
      { code: 'B2', expectedVersion: 1, values: { segment: 'Y' } },
    ] } });
    expect(r.ok && r.value[0]).toMatchObject({ code: 'B2', ok: true, request: { channel: 'grid' } });
  });

  test('a direct entity takes no change requests', async () => {
    const r = await requestor.functions.submitChangeRequest.invoke({ input: { ...key('R1', 'Region'), kind: 'create', values: {} } });
    expect(errorsOf(r)).toEqual(['null:invalid']);
    expect(!r.ok && r.errors[0].message).toBe('This entity saves directly');
  });
});

describe('decide', () => {
  test('approve applies the update as the requester and links the history', async () => {
    const { id } = await pendingOf('E1');
    const r = await approve(approverEmea, 'E1');
    expect(r.ok && r.value).toMatchObject({ id, state: 'approved', decidedBy: 'approver.emea@example.com', stale: false });
    expect(await admin.functions.getMember.invoke({ input: key('E1') }))
      .toMatchObject({ version: 2, values: { segment: 'Big' }, modifiedBy: 'requestor.emea@example.com' });
    const h = await admin.functions.getMemberHistory.invoke({ input: key('E1') });
    expect(h.find((e) => e.version === 2)).toMatchObject({
      changeRequestId: id, approvedBy: 'approver.emea@example.com', changedBy: 'requestor.emea@example.com', channel: 'api',
    });
  });

  test('nobody approves their own request', async () => {
    const own = await edit(steward, 'E7', { segment: 'Own' });
    await expect(decide(steward, idOf(own), 1, 'approve')).rejects.toThrow(/forbidden/i);
    const mine = await edit(admin, 'E10', { segment: 'Mine' });
    await expect(decide(admin, idOf(mine), 1, 'approve')).rejects.toThrow(/forbidden/i);
  });

  test('out of scope looks exactly like a missing id', async () => {
    const { id, revision } = await pendingOf('E9');
    const message = async (p: Promise<unknown>) => (await p.then(() => 'resolved', (e: Error) => e.message));
    const outOfScope = await message(decide(approverApac, id, revision, 'approve'));
    const missing = await message(decide(approverApac, NO_ID, 1, 'approve'));
    expect(outOfScope).toMatch(/forbidden/i);
    expect(outOfScope.replace(id, '<id>')).toBe(missing.replace(NO_ID, '<id>'));
    expect(await approverApac.functions.getChangeRequest.invoke({ input: { id } })).toBeNull();
    expect(await approverApac.functions.getChangeRequest.invoke({ input: { id: NO_ID } })).toBeNull();
  });

  test('a move needs an approver covering both regions', async () => {
    const id = idOf(await submit(requestorBoth, { code: 'E3', kind: 'update', baseVersion: 1, values: { region: 'APAC' } }));
    for (const c of [approverEmea, approverApac]) {
      expect(await c.functions.getChangeRequest.invoke({ input: { id } })).toBeNull();
      await expect(decide(c, id, 1, 'approve')).rejects.toThrow(/forbidden/i);
      expect((await list(c, { view: 'toDecide', pageSize: 200 })).rows.map((r) => r.id)).not.toContain(id);
    }
    expect((await list(approverApac, { view: 'toDecide' })).total).toBe(0);
    expect((await list(approverBoth, { view: 'toDecide', pageSize: 200 })).rows.map((r) => r.id)).toContain(id);
    expect(await approverBoth.functions.getChangeRequest.invoke({ input: { id } })).toMatchObject({ id, canDecide: true, canEdit: false });
    expect(errorsOf(await decide(approverBoth, id, 1, 'approve'))).toEqual([]);
    expect(await admin.functions.getMember.invoke({ input: key('E3') })).toMatchObject({ values: { region: 'APAC' } });
  });

  test('a stale request is refused until the requester updates it', async () => {
    const id = idOf(await edit(requestor, 'E4', { segment: 'Late' }));
    const db = await sqlAdmin();
    const mode = (v: string) => db.request().input('m', m).input('v', v)
      .query(`UPDATE e SET editMode = @v FROM mdm.Entity e JOIN mdm.Model mo ON mo.id = e.modelId WHERE mo.code = @m AND e.code = 'Customer'`);
    await mode('direct');
    expect((await admin.functions.updateMember.invoke({ input: { ...key('E4'), expectedVersion: 1, values: { segment: 'Direct' } } })).ok).toBe(true);
    await mode('approval');
    const r = await decide(approverEmea, id, 1, 'approve');
    expect(errorsOf(r)).toEqual(['null:conflict']);
    expect(!r.ok && r.errors[0].message).toBe('The member changed since this request was made');
    expect(await approverEmea.functions.getChangeRequest.invoke({ input: { id } })).toMatchObject({ state: 'pending', stale: true });
    const u = await requestor.functions.updateChangeRequest.invoke({ input: { id, expectedRevision: 1, values: { segment: 'Late' } } });
    expect(u.ok && u.value).toMatchObject({ revision: 2, stale: false });
    expect(errorsOf(await decide(approverEmea, id, 2, 'approve'))).toEqual([]);
    expect(await admin.functions.getMember.invoke({ input: key('E4') })).toMatchObject({ version: 3, values: { segment: 'Late' } });
  });

  test('approve applies after the requester lost access', async () => {
    const lost = await signInAs('requestor.lost@example.com');
    const id = idOf(await edit(lost, 'E8', { segment: 'Gone' }));
    await (await sqlAdmin()).request().query(`DELETE FROM mdm.RoleAssignment WHERE userEmail = 'requestor.lost@example.com'`);
    // Still their request to see, but no longer theirs to edit or withdraw.
    expect(await lost.functions.getChangeRequest.invoke({ input: { id } })).toMatchObject({ id, canEdit: false });
    expect(errorsOf(await decide(approverEmea, id, 1, 'approve'))).toEqual([]);
    expect(await admin.functions.getMember.invoke({ input: key('E8') })).toMatchObject({ values: { segment: 'Gone' }, modifiedBy: 'requestor.lost@example.com' });
    const h = await admin.functions.getMemberHistory.invoke({ input: key('E8') });
    expect(h.find((e) => e.version === 2)).toMatchObject({ changeRequestId: id, changedBy: 'requestor.lost@example.com' });
  });

  test('data checks re-run on approve: a retired reference blocks it, reject still works', async () => {
    const id = idOf(await submit(requestorBoth, { code: 'N2', kind: 'create', values: { region: 'NORTH' } }));
    await (await sqlAdmin()).request().query(`UPDATE [${m}].[Region] SET status = 'retired' WHERE code = 'NORTH'`);
    expect(errorsOf(await decide(admin, id, 1, 'approve'))).toEqual(['region:reference']);
    expect(await admin.functions.getChangeRequest.invoke({ input: { id } })).toMatchObject({ state: 'pending' });
    expect(await admin.functions.getMember.invoke({ input: key('N2') })).toBeNull();
    expect(errorsOf(await decide(admin, id, 1, 'reject', 'Region is gone'))).toEqual([]);
  });

  test('reject needs a comment and records it', async () => {
    const { id, revision } = await pendingOf('E6');
    expect(errorsOf(await decide(approverEmea, id, revision, 'reject'))).toEqual(['comment:required']);
    expect(errorsOf(await decide(approverEmea, id, revision, 'reject', '   '))).toEqual(['comment:required']);
    const r = await decide(approverEmea, id, revision, 'reject', ' Not now ');
    expect(r.ok && r.value).toMatchObject({ state: 'rejected', decidedBy: 'approver.emea@example.com' });
    const d = await approverEmea.functions.getChangeRequest.invoke({ input: { id } });
    expect(d?.comments).toMatchObject([{ author: 'approver.emea@example.com', body: 'Not now' }]);
    expect(d?.canDecide).toBe(false);
  });

  test('approving a create inserts the member with history v1', async () => {
    const { id } = await pendingOf('N1');
    expect(errorsOf(await approve(approverEmea, 'N1'))).toEqual([]);
    expect(await admin.functions.getMember.invoke({ input: key('N1') }))
      .toMatchObject({ version: 1, name: 'New', values: { region: 'EMEA', segment: 'SMB' }, modifiedBy: 'requestor.emea@example.com' });
    expect(await admin.functions.getMemberHistory.invoke({ input: key('N1') }))
      .toMatchObject([{ version: 1, changeRequestId: id, approvedBy: 'approver.emea@example.com' }]);
  });

  test('approving a status change applies it', async () => {
    expect(errorsOf(await approve(approverEmea, 'E2'))).toEqual([]);
    expect(await admin.functions.getMember.invoke({ input: key('E2') })).toMatchObject({ status: 'retired' });
  });

  test('a change to a field the approver cannot read shows as changed and hidden', async () => {
    const add = await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer',
      attribute: attr({ code: 'taxId', dataType: 'text', length: 20, isSensitive: true }) } });
    expect(add.ok).toBe(true);
    expect((await admin.functions.setFieldAccess.invoke({ input: { modelCode: m, entityCode: 'Customer', attributeCode: 'taxId', role: 'steward', access: 'write' } })).ok)
      .toBe(true);
    const id = idOf(await edit(steward, 'E11', { taxId: 'DE123' }));
    const d = await approverEmea.functions.getChangeRequest.invoke({ input: { id } });
    expect(d?.changedFields).toEqual(['taxId']);
    expect(d?.proposed.masked).toContain('taxId');
    expect(d?.proposed.values).not.toHaveProperty('taxId');
    expect(d?.current?.masked).toContain('taxId');
    expect(d?.proposed.values).toMatchObject({ segment: 'SMB', region: 'EMEA' });
    expect(errorsOf(await decide(approverEmea, id, 1, 'approve'))).toEqual([]);
    expect(await steward.functions.getMember.invoke({ input: key('E11') })).toMatchObject({ values: { taxId: 'DE123' } });
  });

  test('decideChangeRequests decides each item on its own', async () => {
    const [b1, b3, e9] = await Promise.all(['B1', 'B3', 'E9'].map(pendingOf));
    const r = await approverEmea.functions.decideChangeRequests.invoke({ input: { decision: 'approve', items: [
      { id: b1.id, expectedRevision: b1.revision }, { id: e9.id, expectedRevision: e9.revision + 1 }, { id: b3.id, expectedRevision: b3.revision },
    ] } });
    if (!r.ok) throw new Error(errorsOf(r).join());
    expect(r.value.map((x) => (x.ok ? 'ok' : x.errors.map((e) => e.code).join()))).toEqual(['ok', 'conflict', 'ok']);
    expect(r.value.map((x) => x.id)).toEqual([b1.id, e9.id, b3.id]);
  });
});

describe('read', () => {
  test('a reader sees no requests', async () => {
    const { id } = await pendingOf('E5');
    expect(await reader.functions.getChangeRequest.invoke({ input: { id } })).toBeNull();
    expect((await list(reader, { view: 'toDecide' })).total).toBe(0);
    expect((await list(reader, { view: 'mine' })).total).toBe(0);
  });

  test('mine lists the requester\'s requests in every state, newest first, in pages', async () => {
    const all = await list(requestor, { view: 'mine', pageSize: 200 });
    expect(all.rows.every((r) => r.requestedBy === 'requestor.emea@example.com')).toBe(true);
    expect(new Set(all.rows.map((r) => r.state))).toEqual(new Set(['pending', 'approved', 'withdrawn']));
    expect(all.total).toBe(all.rows.length);
    const times = all.rows.map((r) => r.requestedAt);
    expect([...times].sort().reverse()).toEqual(times);
    const first = await list(requestor, { view: 'mine', pageSize: 2 });
    const second = await list(requestor, { view: 'mine', pageSize: 2, after: first.nextCursor! });
    expect([...first.rows, ...second.rows].map((r) => r.id)).toEqual(all.rows.slice(0, 4).map((r) => r.id));
    expect(first.total).toBe(all.total);
    expect((await list(requestor, { view: 'mine', state: 'pending' })).rows.every((r) => r.state === 'pending')).toBe(true);
  });

  test('the batchId filter returns exactly the batch', async () => {
    const { batchId } = (await list(requestor, { view: 'mine', pageSize: 200 })).rows.find((r) => r.code === 'B1')!;
    const r = await list(requestor, { view: 'mine', batchId: batchId! });
    expect(r.rows.map((x) => x.code).sort()).toEqual(['B1', 'B3']);
    expect(r.total).toBe(2);
  });

  test('toDecide shows pending requests of others in the approve scope, flagged stale', async () => {
    const { id } = await pendingOf('E5');
    const r = await list(approverEmea, { view: 'toDecide', pageSize: 200 });
    expect(r.rows.every((x) => x.state === 'pending' && x.requestedBy !== 'approver.emea@example.com')).toBe(true);
    expect(r.rows.find((x) => x.id === id)).toMatchObject({ stale: false });
    expect(r.total).toBe(r.rows.length);
  });

  test('a decided request shows what it changed, and no live row the viewer cannot read', async () => {
    const e1 = (await list(requestor, { view: 'mine', pageSize: 200 })).rows.find((r) => r.code === 'E1')!;
    expect(await approverEmea.functions.getChangeRequest.invoke({ input: { id: e1.id } }))
      .toMatchObject({ state: 'approved', changedFields: ['segment'], current: { code: 'E1', values: { segment: 'Big' } } });
    await (await sqlAdmin()).request()
      .query(`UPDATE [${m}].[Customer] SET region = 'APAC', scope1 = 'APAC', name = 'Secret APAC', version = version + 1 WHERE code = 'E1'`);
    const d = await approverEmea.functions.getChangeRequest.invoke({ input: { id: e1.id } });
    expect(d).toMatchObject({ id: e1.id, state: 'approved', current: null, changedFields: ['segment'] });
    expect(JSON.stringify(d)).not.toContain('Secret APAC');
  });

  test('an unknown view is refused', async () => {
    await expect(list(requestor, { view: 'all' as never })).rejects.toThrow(/invalid view/i);
  });

  test('the requester sees their request with canEdit', async () => {
    const { id } = await pendingOf('E5');
    const d = await requestor.functions.getChangeRequest.invoke({ input: { id } });
    expect(d).toMatchObject({ id, canEdit: true, canDecide: false, changedFields: ['segment'], proposed: { values: { segment: 'B' } } });
    expect(d?.current).toMatchObject({ code: 'E5', values: { segment: 'SMB' } });
  });
});

describe('comments', () => {
  test('requester and approver comment; a reader cannot', async () => {
    const { id } = await pendingOf('E5');
    const a = await requestor.functions.addChangeRequestComment.invoke({ input: { id, body: ' Please check ' } });
    expect(a.ok && a.value).toMatchObject({ author: 'requestor.emea@example.com', body: 'Please check' });
    expect((await approverEmea.functions.addChangeRequestComment.invoke({ input: { id, body: 'Looking' } })).ok).toBe(true);
    await expect(reader.functions.addChangeRequestComment.invoke({ input: { id, body: 'Hi' } })).rejects.toThrow(/forbidden/i);
    const d = await requestor.functions.getChangeRequest.invoke({ input: { id } });
    expect(d?.comments.map((c) => c.body)).toEqual(['Please check', 'Looking']);
  });

  test('body rules and closed requests', async () => {
    const { id } = await pendingOf('E5');
    expect(errorsOf(await requestor.functions.addChangeRequestComment.invoke({ input: { id, body: '  ' } }))).toEqual(['body:required']);
    expect(errorsOf(await requestor.functions.addChangeRequestComment.invoke({ input: { id, body: 'x'.repeat(4001) } }))).toEqual(['body:tooLong']);
    const e1 = (await list(requestor, { view: 'mine', pageSize: 200 })).rows.find((r) => r.code === 'E1')!;
    const closed = await requestor.functions.addChangeRequestComment.invoke({ input: { id: e1.id, body: 'Late' } });
    expect(errorsOf(closed)).toEqual(['null:invalid']);
    expect(!closed.ok && closed.errors[0].message).toBe('This request is closed');
  });
});

describe('ownership follows the user id', () => {
  test('after an email change the requester still cannot approve, and keeps the request as theirs', async () => {
    for (const e of ['owner.new@example.com', 'owner.old@example.com']) {
      await grant(e, 'requestor', { model: m, scope1: 'EMEA' });
      await grant(e, 'approver', { model: m, scope1: 'EMEA' });
    }
    const owner = await signInAs('owner.new@example.com'); // sub A, email now Y
    const id = idOf(await submit(owner, { code: 'OWN1', kind: 'create', values: { region: 'EMEA' } }));
    const db = await sqlAdmin();
    const stored = (await db.request().input('id', id).query<{ requestedById: string }>('SELECT requestedById FROM mdm.ChangeRequest WHERE id = @id')).recordset[0];
    expect(stored.requestedById).toBe(await userId(owner));
    // As if the request was made under the old email X before the change.
    await db.request().input('id', id).query(`UPDATE mdm.ChangeRequest SET requestedBy = 'owner.old@example.com' WHERE id = @id`);

    await expect(decide(owner, id, 1, 'approve')).rejects.toThrow(/forbidden/i);
    expect((await list(owner, { view: 'mine', pageSize: 200 })).rows.map((r) => r.id)).toContain(id);
    expect((await list(owner, { view: 'toDecide', pageSize: 200 })).rows.map((r) => r.id)).not.toContain(id);
    expect(await owner.functions.getChangeRequest.invoke({ input: { id } })).toMatchObject({ canEdit: true, canDecide: false });

    const other = await signInAs('owner.old@example.com'); // sub B, holds email X now
    expect((await list(other, { view: 'mine', pageSize: 200 })).rows.map((r) => r.id)).not.toContain(id);
    expect((await list(other, { view: 'toDecide', pageSize: 200 })).rows.map((r) => r.id)).toContain(id);
    expect(await other.functions.getChangeRequest.invoke({ input: { id } })).toMatchObject({ canEdit: false, canDecide: true });
    await expect(other.functions.withdrawChangeRequest.invoke({ input: { id, expectedRevision: 1 } })).rejects.toThrow(/forbidden/i);
  });
});

describe('slow rule pattern', () => {
  test('bulk approve shares one time limit across its items', async () => {
    const ref = { modelCode: m, entityCode: 'Slow' };
    expect((await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Slow', name: 'Slow', isReference: false } })).ok).toBe(true);
    expect((await admin.functions.addAttribute.invoke({ input: { ...ref, attribute: attr({ code: 'title', dataType: 'text', length: 100 }) } })).ok).toBe(true);
    expect((await admin.functions.setEditMode.invoke({ input: { ...ref, editMode: 'approval' } })).ok).toBe(true);
    await grant('approver.slow@example.com', 'approver', { model: m });
    const approver = await signInAs('approver.slow@example.com');
    const items: { id: string; expectedRevision: number }[] = [];
    for (let i = 1; i <= 6; i++) {
      const r = await admin.functions.submitChangeRequest.invoke({ input: { ...ref, code: `S${i}`, kind: 'create', values: { title: 'a'.repeat(40) + '!' } } });
      items.push({ id: idOf(r), expectedRevision: 1 });
    }
    const saved = await admin.functions.saveBusinessRule.invoke({ input: { ...ref, name: 'Slow', enabled: true, priority: 1,
      definition: { when: null, then: [{ kind: 'pattern', field: 'title', pattern: '^(a+)+$' }], else: [], severity: 'error' } } });
    expect(errorsOf(saved)).toEqual([]);
    const t = performance.now();
    const r = await approver.functions.decideChangeRequests.invoke({ input: { decision: 'approve', items } });
    const ms = performance.now() - t;
    if (!r.ok) throw new Error(errorsOf(r).join());
    expect(r.value.map((x) => (x.ok ? 'ok' : x.errors.map((e) => e.code).join()))).toEqual(Array(6).fill('rule'));
    expect(ms).toBeLessThan(4000);
  }, 30_000);
});
