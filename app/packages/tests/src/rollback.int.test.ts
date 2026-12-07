import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, MemberStatus, MemberValue, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;
let stewardNoTax: TestClient;
let reader: TestClient;
let requestor: TestClient;
let approver: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const key = (code: string, entityCode = 'Customer') => ({ modelCode: m, entityCode, code });
const rollback = (c: TestClient, code: string, toVersion: number, expectedVersion: number, entityCode = 'Customer') =>
  c.functions.rollbackMember.invoke({ input: { ...key(code, entityCode), toVersion, expectedVersion } });
async function edit(c: TestClient, code: string, expectedVersion: number, values: Record<string, MemberValue>, name?: string | null, entityCode = 'Customer') {
  const r = await c.functions.updateMember.invoke({ input: { ...key(code, entityCode), expectedVersion, values, ...(name !== undefined && { name }) } });
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
}
async function setStatus(code: string, expectedVersion: number, status: MemberStatus) {
  const r = await steward.functions.setMemberStatus.invoke({ input: { ...key(code), expectedVersion, status } });
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
}
const history = (c: TestClient, code: string, entityCode = 'Customer') => c.functions.getMemberHistory.invoke({ input: key(code, entityCode) });
const member = (code: string) => steward.functions.getMember.invoke({ input: key(code) });

beforeAll(async () => {
  m = uniqueCode('rb');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  expect((await admin.functions.createModel.invoke({ input: { code: m, name: 'CRM' } })).ok).toBe(true);
  for (const e of ['Region', 'Country']) await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: true } });
  for (const e of ['Customer', 'Supplier']) await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } });
  const add = (entityCode: string, a: Record<string, unknown>) => admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode, attribute: attr(a) } });
  for (const entityCode of ['Customer', 'Supplier']) {
    for (const r of [
      await add(entityCode, { code: 'region', dataType: 'reference', mandatory: true, reference: { modelCode: m, entityCode: 'Region' } }),
      await add(entityCode, { code: 'segment', dataType: 'text', length: 20, defaultValue: 'SMB' }),
      await add(entityCode, { code: 'credit', dataType: 'decimal', precision: 18, scale: 4 }),
    ]) expect(r.ok).toBe(true);
    expect((await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode, scopeAttrs: ['region', null, null] } })).ok).toBe(true);
  }
  for (const r of [
    await add('Customer', { code: 'taxId', name: 'Tax ID', dataType: 'text', length: 20, isSensitive: true }),
    await add('Customer', { code: 'country', dataType: 'reference', reference: { modelCode: m, entityCode: 'Country' } }),
  ]) expect(r.ok).toBe(true);
  // Field rules are per role: stewards may write taxId; the model administrator keeps the sensitive default (none).
  expect((await admin.functions.setFieldAccess.invoke({ input: { modelCode: m, entityCode: 'Customer', attributeCode: 'taxId', role: 'steward', access: 'write' } })).ok).toBe(true);
  const db = await sqlAdmin();
  await db.request().query(`INSERT INTO [${m}].[Region] (code, status) VALUES ('EMEA', 'active'), ('APAC', 'active')`);
  await db.request().query(`INSERT INTO [${m}].[Country] (code, status) VALUES ('OLD', 'active'), ('NEW', 'active')`);
  for (const code of ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9', 'A1']) {
    const region = code === 'A1' ? 'APAC' : 'EMEA';
    const r = await admin.functions.createMember.invoke({ input: { ...key(code), name: `${code} v1`, values: { region, credit: '12.5', country: 'OLD' } } });
    expect(r.ok).toBe(true);
  }
  expect((await admin.functions.createMember.invoke({ input: { ...key('S1', 'Supplier'), name: 'S1 v1', values: { region: 'EMEA', credit: '12.5' } } })).ok).toBe(true);
  await edit(admin, 'S1', 1, { segment: 'Mid' }, undefined, 'Supplier');
  expect((await admin.functions.setEditMode.invoke({ input: { modelCode: m, entityCode: 'Supplier', editMode: 'approval' } })).ok).toBe(true);
  await grant('steward.emea@example.com', 'steward', { model: m, scope1: 'EMEA' });
  await grant('steward.notax@example.com', 'administrator', { model: m, scope1: 'EMEA' });
  await grant('reader@example.com', 'readonly', { model: m });
  await grant('requestor.emea@example.com', 'requestor', { model: m, scope1: 'EMEA' });
  await grant('approver.emea@example.com', 'approver', { model: m, scope1: 'EMEA' });
  steward = await signInAs('steward.emea@example.com');
  stewardNoTax = await signInAs('steward.notax@example.com');
  reader = await signInAs('reader@example.com');
  requestor = await signInAs('requestor.emea@example.com');
  approver = await signInAs('approver.emea@example.com');
});

describe('direct entity', () => {
  test('restores v1 after two edits as a new version with channel rollback', async () => {
    const v1 = (await member('E1'))!;
    await edit(steward, 'E1', 1, { segment: 'Mid', taxId: 'T2' }, 'E1 v2');
    await edit(steward, 'E1', 2, { segment: 'Big' });
    const r = await rollback(steward, 'E1', 1, 3);
    expect(errorsOf(r)).toEqual([]);
    const applied = r.ok && 'applied' in r.value ? r.value.applied : null;
    expect(applied).toMatchObject({ version: 4, name: v1.name, status: v1.status, values: v1.values });
    const [h4] = await history(steward, 'E1');
    expect(h4).toMatchObject({ version: 4, channel: 'rollback', restoredFrom: 1, changeRequestId: null });
    expect((await history(steward, 'E1')).find((h) => h.version === 2)?.restoredFrom).toBeNull();
  });

  test('status is not restored', async () => {
    await edit(steward, 'E2', 1, { segment: 'Mid' });
    const moved = await setStatus('E2', 2, 'active');
    const r = await rollback(steward, 'E2', 1, 3);
    expect(r.ok && 'applied' in r.value && r.value.applied).toMatchObject({ version: 4, status: moved.status, values: { segment: 'SMB' } });
  });

  test('an attribute added after the version keeps its current value', async () => {
    await edit(steward, 'E3', 1, { segment: 'Mid' });
    expect((await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr({ code: 'note', dataType: 'text', length: 50 }) } })).ok).toBe(true);
    await edit(steward, 'E3', 2, { note: 'hello' });
    const r = await rollback(steward, 'E3', 1, 3);
    expect(r.ok && 'applied' in r.value && r.value.applied.values).toMatchObject({ segment: 'SMB', note: 'hello' });
  });

  test('nothing differs: invalid "Nothing to change"', async () => {
    await edit(steward, 'E4', 1, { segment: 'X' });
    await edit(steward, 'E4', 2, { segment: 'SMB' });
    const r = await rollback(steward, 'E4', 1, 3);
    expect(errorsOf(r)).toEqual(['null:invalid']);
    expect(!r.ok && r.errors[0].message).toBe('Nothing to change');
  });

  test('a differing field the caller cannot write refuses the whole rollback without revealing it', async () => {
    await edit(steward, 'E5', 1, { taxId: 'SECRET5' });
    await edit(steward, 'E5', 2, { segment: 'Mid' });
    const r = await rollback(stewardNoTax, 'E5', 1, 3);
    expect(errorsOf(r)).toEqual(['taxId:forbiddenField']);
    expect(JSON.stringify(r)).not.toContain('SECRET5');
    expect(await member('E5')).toMatchObject({ version: 3, values: { segment: 'Mid', taxId: 'SECRET5' } });
  });

  test('a hidden field that is the same does not block the rollback', async () => {
    await edit(steward, 'E6', 1, { taxId: 'SECRET6' });
    await edit(steward, 'E6', 2, { segment: 'Mid' });
    const r = await rollback(stewardNoTax, 'E6', 2, 3);
    expect(errorsOf(r)).toEqual([]);
    const applied = r.ok && 'applied' in r.value ? r.value.applied : null;
    expect(applied).toMatchObject({ version: 4, values: { segment: 'SMB' }, masked: expect.arrayContaining(['taxId']) });
    expect(JSON.stringify(r)).not.toContain('SECRET6');
  });

  test('a reference retired since the version is the normal reference error', async () => {
    await edit(steward, 'E7', 1, { country: 'NEW' });
    await (await sqlAdmin()).request().query(`UPDATE [${m}].[Country] SET status = 'retired' WHERE code = 'OLD'`);
    expect(errorsOf(await rollback(steward, 'E7', 1, 2))).toEqual(['country:reference']);
  });

  test('a stale expectedVersion is a conflict', async () => {
    await edit(steward, 'E8', 1, { segment: 'Mid' });
    expect(errorsOf(await rollback(steward, 'E8', 1, 1))).toEqual(['null:conflict']);
  });

  test('no existence oracle: unknown version, current version, unknown and out-of-scope members look alike', async () => {
    await edit(admin, 'A1', 1, { segment: 'Mid' });
    const shape = (code: string) => new RegExp(`Forbidden: rollback on ${m}\\.Customer\\.${code}(?!\\w)`);
    await expect(rollback(steward, 'E8', 99, 2)).rejects.toThrow(shape('E8'));
    await expect(rollback(steward, 'E8', 2, 2)).rejects.toThrow(shape('E8'));
    await expect(rollback(steward, 'NOPE', 1, 2)).rejects.toThrow(shape('NOPE'));
    await expect(rollback(steward, 'A1', 1, 2)).rejects.toThrow(shape('A1'));
    await expect(rollback(reader, 'E8', 1, 2)).rejects.toThrow(/Forbidden/);
  });

  test('a retired member is read-only', async () => {
    await edit(steward, 'E9', 1, { segment: 'Mid' });
    await setStatus('E9', 2, 'retired');
    expect(errorsOf(await rollback(steward, 'E9', 1, 3))).toEqual(['status:transition']);
  });
});

describe('approval entity', () => {
  let requestId: string;

  test('requestor submits the rollback as an update request; only differing fields are proposed', async () => {
    const r = await rollback(requestor, 'S1', 1, 2, 'Supplier');
    expect(errorsOf(r)).toEqual([]);
    const request = r.ok && 'request' in r.value ? r.value.request : null;
    expect(request).toMatchObject({ kind: 'update', state: 'pending', channel: 'rollback', restoredFrom: 1 });
    requestId = request!.id;
    // credit (decimal 12.5 stored as 12.5000) is the same in v1 and today, so it is not proposed.
    const stored = await (await sqlAdmin()).request().input('id', requestId).query<{ proposed: string }>('SELECT proposed FROM mdm.ChangeRequest WHERE id = @id');
    expect(JSON.parse(stored.recordset[0].proposed)).toEqual({ values: { segment: 'SMB' } });
    expect(await requestor.functions.getMember.invoke({ input: key('S1', 'Supplier') })).toMatchObject({ version: 2, values: { segment: 'Mid' } });
  });

  test('a second rollback while the request is open is refused', async () => {
    expect(errorsOf(await rollback(requestor, 'S1', 1, 2, 'Supplier'))).toEqual(['null:pending']);
  });

  test('approving writes history with channel rollback and restoredFrom', async () => {
    expect(errorsOf(await approver.functions.decideChangeRequest.invoke({ input: { id: requestId, expectedRevision: 1, decision: 'approve' } }))).toEqual([]);
    const [h] = await history(approver, 'S1', 'Supplier');
    expect(h).toMatchObject({ version: 3, channel: 'rollback', restoredFrom: 1, changeRequestId: requestId, values: { segment: 'SMB' } });
  });

  test('editing a rollback request clears restoredFrom; the channel stays rollback', async () => {
    const r = await rollback(requestor, 'S1', 2, 3, 'Supplier'); // v2 had segment Mid; v3 (the approved rollback) has SMB
    const request = r.ok && 'request' in r.value ? r.value.request : null;
    expect(request).toMatchObject({ restoredFrom: 2 });
    const u = await requestor.functions.updateChangeRequest.invoke({ input: { id: request!.id, expectedRevision: 1, values: { segment: 'Other' } } });
    expect(errorsOf(u)).toEqual([]);
    expect(u.ok && u.value).toMatchObject({ channel: 'rollback', restoredFrom: null, revision: 2 });
    expect(errorsOf(await approver.functions.decideChangeRequest.invoke({ input: { id: request!.id, expectedRevision: 2, decision: 'approve' } }))).toEqual([]);
    const [h] = await history(approver, 'S1', 'Supplier');
    expect(h).toMatchObject({ version: 4, channel: 'rollback', restoredFrom: null, changeRequestId: request!.id, values: { segment: 'Other' } });
  });
});
