import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, ImportCommitRow, ImportPreviewRow, ImportResult, ImportRow, MemberValue, Result } from '@rayfin-app/shared';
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
const preview = (c: TestClient, rows: ImportRow[], entityCode = 'Customer') =>
  c.functions.previewImport.invoke({ input: { modelCode: m, entityCode, rows } });
async function previewRows(c: TestClient, rows: ImportRow[], entityCode = 'Customer'): Promise<ImportPreviewRow[]> {
  const r = await preview(c, rows, entityCode);
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
}
const commit = (c: TestClient, rows: ImportCommitRow[], entityCode = 'Customer', batchId?: string) =>
  c.functions.importMembers.invoke({ input: { modelCode: m, entityCode, rows, batchId } });
async function commitRows(c: TestClient, rows: ImportCommitRow[], entityCode = 'Customer', batchId?: string): Promise<ImportResult> {
  const r = await commit(c, rows, entityCode, batchId);
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
}
const resultErrors = (r: ImportResult['rows'][number]) => (r.ok ? [] : r.errors.map((e) => `${e.field}:${e.code}`));
const rowErrors = (r: ImportPreviewRow) => (r.action === 'error' ? r.errors.map((e) => `${e.field}:${e.code}`) : []);
const member = (code: string, entityCode = 'Customer') => steward.functions.getMember.invoke({ input: key(code, entityCode) });
async function create(c: TestClient, code: string, values: Record<string, MemberValue>, entityCode = 'Customer') {
  const r = await c.functions.createMember.invoke({ input: { ...key(code, entityCode), name: `${code} name`, values } });
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
}
async function edit(c: TestClient, code: string, expectedVersion: number, values: Record<string, MemberValue>) {
  const r = await c.functions.updateMember.invoke({ input: { ...key(code), expectedVersion, values } });
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
}
async function requestCount() {
  const r = await (await sqlAdmin()).request().input('m', m).query<{ n: number }>('SELECT COUNT(*) AS n FROM mdm.ChangeRequest WHERE modelCode = @m');
  return r.recordset[0].n;
}

beforeAll(async () => {
  m = uniqueCode('imp');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  expect((await admin.functions.createModel.invoke({ input: { code: m, name: 'CRM' } })).ok).toBe(true);
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Region', name: 'Region', isReference: true } });
  for (const e of ['Customer', 'Supplier']) await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } });
  const add = (entityCode: string, a: Record<string, unknown>) => admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode, attribute: attr(a) } });
  for (const entityCode of ['Customer', 'Supplier']) {
    for (const r of [
      await add(entityCode, { code: 'region', dataType: 'reference', mandatory: true, reference: { modelCode: m, entityCode: 'Region' } }),
      await add(entityCode, { code: 'city', dataType: 'text', length: 50 }),
    ]) expect(r.ok).toBe(true);
    expect((await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode, scopeAttrs: ['region', null, null] } })).ok).toBe(true);
  }
  for (const r of [
    await add('Customer', { code: 'taxId', name: 'Tax ID', dataType: 'text', length: 20, isSensitive: true }),
    await add('Customer', { code: 'since', dataType: 'date' }),
    await add('Customer', { code: 'limit', dataType: 'decimal', precision: 18, scale: 2 }),
    await add('Customer', { code: 'rating', dataType: 'text', length: 10 }),
  ]) expect(r.ok).toBe(true);
  // Stewards write taxId but only read rating; the model administrator keeps the sensitive default (none) on taxId.
  for (const [attributeCode, access] of [['taxId', 'write'], ['rating', 'read']] as const) {
    expect((await admin.functions.setFieldAccess.invoke({ input: { modelCode: m, entityCode: 'Customer', attributeCode, role: 'steward', access } })).ok).toBe(true);
  }
  const db = await sqlAdmin();
  await db.request().query(`INSERT INTO [${m}].[Region] (code, status) VALUES ('EMEA', 'active'), ('APAC', 'active')`);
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

  await create(steward, 'E1', { region: 'EMEA', city: 'X' });
  await edit(steward, 'E1', 1, { city: 'Bonn' });
  await create(steward, 'E2', { region: 'EMEA', city: 'Berlin', taxId: 'SECRET2', limit: '7' });
  await create(steward, 'E3', { region: 'EMEA', since: '2026-03-01T10:30:00.000Z', limit: '12.5', taxId: 'T3' });
  await create(steward, 'E4', { region: 'EMEA', taxId: 'T4' });
  await edit(admin, 'E4', 1, { rating: 'GOLD' });
  await create(admin, 'A1', { region: 'APAC' });
  for (const code of ['S1', 'S2', 'S3', 'S4', 'S5']) await create(admin, code, { region: 'EMEA', city: 'Lyon' }, 'Supplier');
  expect((await admin.functions.setEditMode.invoke({ input: { modelCode: m, entityCode: 'Supplier', editMode: 'approval' } })).ok).toBe(true);
});

describe('direct entity', () => {
  test('mixed batch: update, create, unchanged and error', async () => {
    const e1 = (await member('E1'))!;
    const rows = await previewRows(steward, [
      { code: 'E1', values: { city: 'Köln' } },
      { code: 'NEW1', name: 'New one', values: { region: 'EMEA', city: 'Bonn' } },
      { code: 'E2', name: 'E2 name', values: { city: 'Berlin', limit: '7.00' } },
      { code: 'BAD', values: { region: 'EMEA', limit: 'abc' } },
    ]);
    expect(rows.map((r) => r.action)).toEqual(['update', 'create', 'unchanged', 'error']);
    expect(rows[0]).toEqual({ code: 'E1', action: 'update', baseVersion: e1.version, changes: [{ field: 'city', from: 'Bonn', to: 'Köln' }] });
    expect(rows[1]).toEqual({
      code: 'NEW1', action: 'create', baseVersion: null,
      changes: [{ field: 'name', from: null, to: 'New one' }, { field: 'region', from: null, to: 'EMEA' }, { field: 'city', from: null, to: 'Bonn' }],
    });
    expect(rowErrors(rows[3])).toEqual(['limit:type']);
  });

  test('an exported row round-trips unchanged (date with time, decimal scale, reference code)', async () => {
    const e3 = (await member('E3'))!;
    expect(e3.values).toMatchObject({ since: '2026-03-01T10:30:00.000Z', limit: '12.50', region: 'EMEA' });
    // Blank cells are left out of the row, as the client does.
    const values = Object.fromEntries(Object.entries(e3.values).filter(([, v]) => v !== null));
    const [row] = await previewRows(steward, [{ code: 'E3', name: e3.name!, version: e3.version, values }]);
    expect(row).toEqual({ code: 'E3', action: 'unchanged', baseVersion: e3.version, changes: [] });
    // Other spellings of the same values are equal too.
    const [alt] = await previewRows(steward, [{ code: 'E3', values: { since: '2026-03-01T10:30:00Z', limit: '12.5', region: 'emea' } }]);
    expect(alt.action).toBe('unchanged');
  });

  test('a hidden field is never dropped and never revealed', async () => {
    const same = await preview(stewardNoTax, [{ code: 'E2', values: { taxId: 'SECRET2' } }]);
    expect(same.ok && same.value.map(rowErrors)).toEqual([['taxId:forbiddenField']]);
    expect(JSON.stringify(same)).not.toContain('SECRET2');
    const other = await preview(stewardNoTax, [{ code: 'E2', values: { taxId: 'OTHER', city: 'Hamburg' } }]);
    expect(other.ok && other.value.map(rowErrors)).toEqual([['taxId:forbiddenField']]);
    expect(JSON.stringify(other)).not.toContain('SECRET2');
  });

  test('from shows readable values; a read-only field fails when it differs and drops when equal', async () => {
    const [tax] = await previewRows(steward, [{ code: 'E4', values: { taxId: 'T4b' } }]);
    expect(tax).toMatchObject({ action: 'update', changes: [{ field: 'taxId', from: 'T4', to: 'T4b' }] });
    const differs = await preview(steward, [{ code: 'E4', values: { rating: 'SILVER' } }]);
    expect(differs.ok && differs.value.map(rowErrors)).toEqual([['rating:forbiddenField']]);
    expect(JSON.stringify(differs)).not.toContain('GOLD');
    const [equal] = await previewRows(steward, [{ code: 'E4', values: { rating: 'GOLD' } }]);
    expect(equal.action).toBe('unchanged');
  });

  test('an existing code outside the scope is the duplicate createMember gives', async () => {
    const [row] = await previewRows(steward, [{ code: 'A1', values: { region: 'EMEA' } }]);
    expect(rowErrors(row)).toEqual(['code:duplicate']);
    expect(row.action === 'error' && row.errors[0].message).toBe('A member with this code already exists');
    const direct = await steward.functions.createMember.invoke({ input: { ...key('A1'), values: { region: 'EMEA' } } });
    expect(!direct.ok && direct.errors).toEqual(row.action === 'error' && row.errors);
  });

  test('a stale file version is a conflict', async () => {
    const [row] = await previewRows(steward, [{ code: 'E1', version: 1, values: { city: 'Köln' } }]);
    expect(rowErrors(row)).toEqual(['null:conflict']);
    expect(row.action === 'error' && row.errors[0].message).toBe('Changed since your export (version 1, now 2)');
  });

  test('blank values never clear a field; the batch goes on', async () => {
    const rows = await previewRows(steward, [
      { code: 'E1', values: { city: null } },
      { code: 'E1', values: { city: '' } },
      { code: 'E1', name: '', values: {} },
      { code: 'E1', name: null as never, values: { city: '  ' } },
      { code: 'NEW3', values: { region: 'EMEA', city: null } },
      { code: 'E1', values: { city: 'Köln' } },
    ]);
    expect(rows.map(rowErrors)).toEqual([['city:invalid'], ['city:invalid'], ['name:invalid'], ['name:invalid', 'city:invalid'], ['city:invalid'], []]);
    expect(rows[0].action === 'error' && rows[0].errors[0].message).toBe('Blank values are not imported');
    expect(rows[5].action).toBe('update');
  });

  test('caps and access', async () => {
    const many = Array.from({ length: 501 }, (_, i) => ({ code: `N${i}`, values: {} }));
    const capped = await preview(steward, many);
    expect(errorsOf(capped)).toEqual(['rows:invalid']);
    expect(!capped.ok && capped.errors[0].message).toBe('At most 500 rows per call');
    const malformed = await preview(steward, [{ code: 1 } as never]);
    expect(errorsOf(malformed)).toEqual(['rows:invalid']);
    expect(!malformed.ok && malformed.errors[0].message).toBe('Every row needs a code');
    await expect(preview(reader, [{ code: 'E1', values: { city: 'Köln' } }])).rejects.toThrow(/Forbidden/);
  });
});

describe('approval entity', () => {
  test('an update previews through propose', async () => {
    const [row] = await previewRows(requestor, [{ code: 'S2', values: { city: 'Paris' } }], 'Supplier');
    expect(row).toEqual({ code: 'S2', action: 'update', baseVersion: 1, changes: [{ field: 'city', from: 'Lyon', to: 'Paris' }] });
  });

  test('an open request on the member is pending', async () => {
    const s = await requestor.functions.submitChangeRequest.invoke({ input: { ...key('S1', 'Supplier'), kind: 'update', baseVersion: 1, values: { city: 'Rome' } } });
    expect(errorsOf(s)).toEqual([]);
    const [row] = await previewRows(requestor, [{ code: 'S1', values: { city: 'Paris' } }], 'Supplier');
    expect(rowErrors(row)).toEqual(['null:pending']);
  });

  test('a pending create of the same code is a duplicate', async () => {
    const s = await requestor.functions.submitChangeRequest.invoke({ input: { ...key('S9', 'Supplier'), kind: 'create', values: { region: 'EMEA' } } });
    expect(errorsOf(s)).toEqual([]);
    const [row] = await previewRows(requestor, [{ code: 'S9', values: { region: 'EMEA' } }], 'Supplier');
    expect(rowErrors(row)).toEqual(['code:duplicate']);
    expect(row.action === 'error' && row.errors[0].message).toContain('already requested');
  });
});

describe('importMembers, direct entity', () => {
  test('mixed: an update and a create land with channel import; the bad row is reported', async () => {
    const e2 = (await member('E2'))!;
    const r = await commitRows(steward, [
      { code: 'E2', expectedVersion: e2.version, values: { city: 'Hamburg' } },
      { code: 'NEW4', name: 'New four', expectedVersion: null, values: { region: 'EMEA', city: 'Bonn' } },
      { code: 'BAD2', expectedVersion: null, values: { region: 'EMEA', limit: 'abc' } },
    ]);
    expect(r.batchId).toBeNull();
    expect(r.rows.slice(0, 2)).toEqual([{ code: 'E2', ok: true, action: 'updated' }, { code: 'NEW4', ok: true, action: 'created' }]);
    expect(resultErrors(r.rows[2])).toEqual(['limit:type']);
    expect((await member('E2'))!).toMatchObject({ version: e2.version + 1, values: { city: 'Hamburg' } });
    expect((await member('NEW4'))!).toMatchObject({ name: 'New four', values: { city: 'Bonn' } });
    expect(await member('BAD2')).toBeNull();
    for (const code of ['E2', 'NEW4']) {
      const [last] = await steward.functions.getMemberHistory.invoke({ input: key(code) });
      expect(last.channel).toBe('import');
    }
  });

  test('an edit after the preview is a conflict and is kept', async () => {
    const [row] = await previewRows(steward, [{ code: 'E1', values: { city: 'Essen' } }]);
    const v = row.action === 'update' ? row.baseVersion! : -1;
    await edit(steward, 'E1', v, { city: 'Mainz' });
    const r = await commitRows(steward, [{ code: 'E1', expectedVersion: v, values: { city: 'Essen' } }]);
    expect(r.rows.map(resultErrors)).toEqual([['null:conflict']]);
    expect((await member('E1'))!.values.city).toBe('Mainz');
  });

  test('a create raced by another create is a duplicate', async () => {
    const [row] = await previewRows(steward, [{ code: 'NEW5', values: { region: 'EMEA' } }]);
    expect(row.action).toBe('create');
    await create(steward, 'NEW5', { region: 'EMEA' });
    const r = await commitRows(steward, [{ code: 'NEW5', expectedVersion: null, values: { region: 'EMEA', city: 'Ulm' } }]);
    expect(r.rows.map(resultErrors)).toEqual([['code:duplicate']]);
  });

  test('an unchanged row sent anyway is ok and writes nothing; read-only equal columns pass', async () => {
    const e4 = (await member('E4'))!;
    const r = await commitRows(steward, [{ code: 'E4', version: e4.version, expectedVersion: e4.version, values: { rating: 'GOLD', taxId: 'T4' } }]);
    expect(r.rows).toEqual([{ code: 'E4', ok: true, action: 'updated' }]);
    expect((await member('E4'))!.version).toBe(e4.version);
  });

  test('blank values, file version and validation as in the preview', async () => {
    const e2 = (await member('E2'))!;
    const r = await commitRows(steward, [
      { code: 'E2', expectedVersion: e2.version, values: { city: '' } },
      { code: 'E2', version: 1, expectedVersion: e2.version, values: { city: 'Kiel' } },
      { code: 'A1', expectedVersion: 1, values: { city: 'Kiel' } },
    ]);
    expect(r.rows.map(resultErrors)).toEqual([['city:invalid'], ['null:conflict'], ['null:invalid']]);
    expect(!r.rows[2].ok && r.rows[2].errors[0].message).toBe('You cannot change this member');
    expect((await member('E2'))!.version).toBe(e2.version);
    const capped = await commit(steward, Array.from({ length: 501 }, (_, i) => ({ code: `N${i}`, expectedVersion: null, values: {} })));
    expect(!capped.ok && capped.errors[0].message).toBe('At most 500 rows per call');
    const malformed = await commit(steward, [{ code: 1 } as never]);
    expect(!malformed.ok && malformed.errors[0].message).toBe('Every row needs a code');
    await expect(commit(reader, [{ code: 'E1', expectedVersion: 1, values: { city: 'Köln' } }])).rejects.toThrow(/Forbidden/);
  });
});

describe('importMembers, approval entity', () => {
  const requests = async (batchId: string) => (await (await sqlAdmin()).request().input('b', batchId)
    .query<{ memberCode: string; channel: string; state: string }>('SELECT memberCode, channel, state FROM mdm.ChangeRequest WHERE batchId = @b ORDER BY memberCode')).recordset;

  test('two calls share one batch of import requests; members are unchanged until approved', async () => {
    const first = await commitRows(requestor, [
      { code: 'S3', expectedVersion: 1, values: { city: 'Paris', region: 'EMEA' } },
      { code: 'S30', expectedVersion: null, values: { region: 'EMEA', city: 'Nice' } },
    ], 'Supplier');
    expect(first.rows).toEqual([{ code: 'S3', ok: true, action: 'requested' }, { code: 'S30', ok: true, action: 'requested' }]);
    const batchId = first.batchId!;
    expect(batchId).toMatch(/^[0-9a-f-]{36}$/i);
    const second = await commitRows(requestor, [
      { code: 'S4', expectedVersion: 1, values: { city: 'Lille' } },
      { code: 'S31', expectedVersion: null, values: { region: 'EMEA' } },
    ], 'Supplier', batchId);
    expect(second.batchId).toBe(batchId);
    expect(second.rows.every((r) => r.ok)).toBe(true);
    expect(await requests(batchId)).toEqual(['S3', 'S30', 'S31', 'S4'].map((memberCode) => ({ memberCode, channel: 'import', state: 'pending' })));
    expect((await member('S3', 'Supplier'))!).toMatchObject({ version: 1, values: { city: 'Lyon' } });
    expect(await member('S30', 'Supplier')).toBeNull();

    const p = await approver.functions.listChangeRequests.invoke({ input: { modelCode: m, view: 'toDecide', batchId } });
    const s3 = p.rows.find((r) => r.code === 'S3')!;
    const d = await approver.functions.decideChangeRequest.invoke({ input: { id: s3.id, expectedRevision: s3.revision, decision: 'approve' } });
    expect(errorsOf(d)).toEqual([]);
    const [last] = await steward.functions.getMemberHistory.invoke({ input: key('S3', 'Supplier') });
    expect(last).toMatchObject({ version: 2, channel: 'import', values: { city: 'Paris' } });
  });

  test('a batchId that is not the caller\'s in this entity is refused and nothing is inserted', async () => {
    const g = await admin.functions.submitChangeRequests.invoke({ input: { modelCode: m, entityCode: 'Supplier', rows: [{ code: 'S5', expectedVersion: 1, values: { city: 'Metz' } }] } });
    const foreign = g.ok && g.value[0].ok ? g.value[0].request.batchId! : '';
    expect(foreign).toBeTruthy();
    const before = await requestCount();
    for (const batchId of [foreign, '00000000-0000-0000-0000-000000000000', 'nope']) {
      const r = await commit(requestor, [{ code: 'S32', expectedVersion: null, values: { region: 'EMEA' } }], 'Supplier', batchId);
      expect(errorsOf(r)).toEqual(['batchId:invalid']);
      expect(!r.ok && r.errors[0].message).toBe('Unknown batch');
    }
    expect(await requestCount()).toBe(before);
  });
});

test('a preview writes nothing', async () => {
  const versions = async () => Promise.all(['E1', 'E2', 'E3', 'E4'].map(async (c) => (await member(c))!.version));
  const before = { versions: await versions(), requests: await requestCount(), s2: (await member('S2', 'Supplier'))!.version };
  await previewRows(steward, [
    { code: 'E1', values: { city: 'Köln' } }, { code: 'E4', values: { taxId: 'T4c' } }, { code: 'NEW2', values: { region: 'EMEA' } },
  ]);
  await previewRows(requestor, [{ code: 'S2', values: { city: 'Paris' } }, { code: 'S10', values: { region: 'EMEA' } }], 'Supplier');
  expect({ versions: await versions(), requests: await requestCount(), s2: (await member('S2', 'Supplier'))!.version }).toEqual(before);
  expect(await member('NEW2')).toBeNull();
});

describe('import row status', () => {
  test('import row with status active creates an active member', async () => {
    const [p] = await previewRows(steward, [{ code: 'ST1', status: 'active', values: { region: 'EMEA' } }]);
    expect(p).toMatchObject({ action: 'create' });
    expect(p.action === 'create' && p.changes).toContainEqual({ field: 'status', from: null, to: 'active' });
    expect((await commitRows(steward, [{ code: 'ST1', status: 'active', expectedVersion: null, values: { region: 'EMEA' } }])).rows[0]).toMatchObject({ ok: true, action: 'created' });
    expect((await member('ST1'))!.status).toBe('active');
    const h = await steward.functions.getMemberHistory.invoke({ input: key('ST1') });
    expect(h.map((e) => [e.version, e.status])).toEqual([[1, 'active']]);
  });

  test('status on an existing member is ignored', async () => {
    await create(steward, 'ST2', { region: 'EMEA', city: 'Bonn' });
    const act = await admin.functions.setMemberStatus.invoke({ input: { ...key('ST2'), expectedVersion: 1, status: 'active' } });
    expect(act.ok).toBe(true);
    const off = await admin.functions.setMemberStatus.invoke({ input: { ...key('ST2'), expectedVersion: 2, status: 'inactive' } });
    expect(off.ok).toBe(true);
    const row = { code: 'ST2', status: 'active' as const, values: { city: 'Köln' } };
    expect((await previewRows(steward, [row]))[0]).toMatchObject({ action: 'update', changes: [{ field: 'city', from: 'Bonn', to: 'Köln' }] });
    expect((await commitRows(steward, [{ ...row, expectedVersion: 3 }])).rows[0]).toMatchObject({ ok: true, action: 'updated' });
    expect(await member('ST2')).toMatchObject({ status: 'inactive', values: { city: 'Köln' } });
  });

  test('status outside draft/active is a row error', async () => {
    const row = { code: 'ST3', status: 'retired' as never, values: { region: 'EMEA' } };
    expect(rowErrors((await previewRows(steward, [row]))[0])).toEqual(['status:invalid']);
    expect(resultErrors((await commitRows(steward, [{ ...row, expectedVersion: null }])).rows[0])).toEqual(['status:invalid']);
    expect(await member('ST3')).toBeNull();
  });

  test('status on an approval entity is a row error', async () => {
    const row = { code: 'ST4', status: 'active' as const, values: { region: 'EMEA' } };
    expect(rowErrors((await previewRows(requestor, [row], 'Supplier'))[0])).toEqual(['status:invalid']);
    expect(resultErrors((await commitRows(requestor, [{ ...row, expectedVersion: null }], 'Supplier')).rows[0])).toEqual(['status:invalid']);
  });
});

describe('preview duplicate pool', () => {
  test('preview prefilters the pool when every rule has an exact field', async () => {
    const db = await sqlAdmin();
    const rule = await admin.functions.saveDuplicateRule.invoke({ input: { modelCode: m, entityCode: 'Customer', name: 'Same city', fields: [{ field: 'city', method: 'exact' }] } });
    expect(rule.ok).toBe(true);
    await db.request().query(`INSERT INTO [${m}].[Customer] (code, name, status, region, city)
      SELECT 'BULK' + CAST(n AS varchar(10)), 'Bulk', 'active', 'EMEA', 'City' + CAST(n AS varchar(10))
      FROM (SELECT TOP (600) ROW_NUMBER() OVER (ORDER BY (SELECT 1)) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b) t`);
    const rows = await previewRows(admin, [
      { code: 'Q1', values: { region: 'EMEA', city: 'city7' } },
      { code: 'Q2', values: { region: 'EMEA', city: 'City600' } },
      { code: 'Q3', values: { region: 'EMEA', city: 'Nowhere' } },
    ]);
    expect(rows.map((r) => ('duplicates' in r ? r.duplicates : undefined))).toEqual([['BULK7'], ['BULK600'], undefined]);
    expect(rows.some((r) => 'duplicatesUnchecked' in r)).toBe(false);
  });
});
