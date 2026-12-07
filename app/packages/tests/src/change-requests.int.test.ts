import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, MdmFunctionsSchema, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let requestor: TestClient;
let steward: TestClient;
let reader: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const key = (code: string, entityCode = 'Customer') => ({ modelCode: m, entityCode, code });
type SubmitInput = MdmFunctionsSchema['submitChangeRequest']['input']['input'];
const submit = (c: TestClient, input: Omit<SubmitInput, 'modelCode' | 'entityCode'>) =>
  c.functions.submitChangeRequest.invoke({ input: { modelCode: m, entityCode: 'Customer', ...input } });
const edit = (c: TestClient, code: string, values: Record<string, string>) => submit(c, { code, kind: 'update', baseVersion: 1, values });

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
  await (await sqlAdmin()).request().query(`INSERT INTO [${m}].[Region] (code, status) VALUES ('EMEA', 'active'), ('APAC', 'active')`);
  for (const code of ['E1', 'E2', 'E4', 'E5', 'E6', 'E9', 'B1', 'B2', 'B3']) {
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
  requestor = await signInAs('requestor.emea@example.com');
  steward = await signInAs('steward.emea@example.com');
  reader = await signInAs('reader@example.com');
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

  test('updateChangeRequest: requester only, at the current revision, rebased on the live version', async () => {
    const r = await edit(requestor, 'E5', { segment: 'A' });
    if (!r.ok) throw new Error(errorsOf(r).join());
    // Moves the member on, so the request is stale until updated.
    await (await sqlAdmin()).request().query(`UPDATE [${m}].[Customer] SET version = version + 1 WHERE code = 'E5'`);
    const id = r.value.id;
    const updated = await requestor.functions.updateChangeRequest.invoke({ input: { id, expectedRevision: 1, values: { segment: 'B' } } });
    expect(updated.ok && updated.value).toMatchObject({ id, revision: 2, stale: false, state: 'pending' });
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
    expect(b1.request).toMatchObject({ code: 'B1', channel: 'grid', kind: 'update' });
    expect(b1.request.batchId).toBeTruthy();
    expect(b3.request.batchId).toBe(b1.request.batchId);
  });

  test('a direct entity takes no change requests', async () => {
    const r = await requestor.functions.submitChangeRequest.invoke({ input: { ...key('R1', 'Region'), kind: 'create', values: {} } });
    expect(errorsOf(r)).toEqual(['null:invalid']);
    expect(!r.ok && r.errors[0].message).toBe('This entity saves directly');
  });
});
