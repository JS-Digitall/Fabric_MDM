import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, MemberValue, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;
let reader: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const key = (code: string) => ({ modelCode: m, entityCode: 'Customer', code });

beforeAll(async () => {
  m = uniqueCode('crm');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  expect((await admin.functions.createModel.invoke({ input: { code: m, name: 'CRM' } })).ok).toBe(true);
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Region', name: 'Region', isReference: true } });
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
  const add = (a: Record<string, unknown>) => admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr(a) } });
  for (const r of [
    await add({ code: 'region', dataType: 'reference', mandatory: true, reference: { modelCode: m, entityCode: 'Region' } }),
    await add({ code: 'revenue', dataType: 'decimal', precision: 38, scale: 4 }),
    await add({ code: 'segment', dataType: 'text', length: 20, defaultValue: 'SMB' }),
    await add({ code: 'founded', dataType: 'date' }),
  ]) expect(r.ok).toBe(true);
  expect((await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['region', null, null] } })).ok).toBe(true);
  await (await sqlAdmin()).request().query(
    `INSERT INTO [${m}].[Region] (code, status) VALUES ('EMEA', 'active'), ('APAC', 'active'), ('OLD', 'retired')`);
  await grant('steward.emea@example.com', 'steward', { model: m, scope1: 'EMEA' });
  await grant('reader@example.com', 'readonly', { model: m });
  steward = await signInAs('steward.emea@example.com');
  reader = await signInAs('reader@example.com');
});

async function create(c: TestClient, code: string, values: Record<string, MemberValue>, name: string | null = null) {
  return c.functions.createMember.invoke({ input: { ...key(code), name, values } });
}

describe('member functions', () => {
  test('steward creates a draft member with defaults and history v1', async () => {
    const r = await create(steward, 'E1', { region: 'EMEA', founded: '2020-05-17' }, 'Acme EMEA');
    expect(r.ok && r.value).toMatchObject({ code: 'E1', name: 'Acme EMEA', status: 'draft', version: 1, modifiedBy: 'steward.emea@example.com',
      values: { region: 'EMEA', segment: 'SMB', revenue: null, founded: '2020-05-17' } });
    const h = await steward.functions.getMemberHistory.invoke({ input: key('E1') });
    expect(h).toEqual([expect.objectContaining({ version: 1, status: 'draft', channel: 'api', changedBy: 'steward.emea@example.com',
      values: expect.objectContaining({ region: 'EMEA', segment: 'SMB' }) })]);
  });

  test('createMember ignores a raw status and creates a draft', async () => {
    const r = await steward.functions.createMember.invoke({ input: { ...key('E1s'), values: { region: 'EMEA' }, status: 'active' } as never });
    expect(r.ok && r.value.status).toBe('draft');
  });

  test('steward cannot create or move a member outside EMEA', async () => {
    expect(errorsOf(await create(steward, 'X1', { region: 'APAC' }))).toEqual(['region:invalid']);
    await create(steward, 'E2', { region: 'EMEA' });
    const moved = await steward.functions.updateMember.invoke({ input: { ...key('E2'), expectedVersion: 1, values: { region: 'APAC' } } });
    expect(errorsOf(moved)).toEqual(['region:invalid']);
    expect(await admin.functions.getMember.invoke({ input: key('E2') })).toMatchObject({ version: 1, values: { region: 'EMEA' } });
  });

  test('steward cannot see or edit APAC members', async () => {
    expect((await create(admin, 'A1', { region: 'APAC' })).ok).toBe(true);
    expect(await steward.functions.getMember.invoke({ input: key('A1') })).toBeNull();
    expect(await steward.functions.getMemberHistory.invoke({ input: key('A1') })).toEqual([]);
    await expect(steward.functions.updateMember.invoke({ input: { ...key('A1'), expectedVersion: 1, values: { segment: 'X' } } }))
      .rejects.toThrow(/forbidden/i);
  });

  test('concurrent update: second save gets conflict, first value survives', async () => {
    await create(steward, 'E3', { region: 'EMEA' });
    const first = await steward.functions.updateMember.invoke({ input: { ...key('E3'), expectedVersion: 1, values: { segment: 'First' } } });
    expect(first.ok && first.value.version).toBe(2);
    const second = await admin.functions.updateMember.invoke({ input: { ...key('E3'), expectedVersion: 1, values: { segment: 'Second' } } });
    expect(errorsOf(second)).toEqual(['null:conflict']);
    expect(await steward.functions.getMember.invoke({ input: key('E3') })).toMatchObject({ version: 2, values: { segment: 'First' } });
  });

  test('lifecycle: draft→active→retired allowed; retired→active and editing retired refused', async () => {
    await create(steward, 'E4', { region: 'EMEA' });
    const status = (s: 'active' | 'retired', v: number) => steward.functions.setMemberStatus.invoke({ input: { ...key('E4'), expectedVersion: v, status: s } });
    expect((await status('active', 1)).ok).toBe(true);
    expect((await status('retired', 2)).ok).toBe(true);
    expect(errorsOf(await status('active', 3))).toEqual(['status:transition']);
    expect(errorsOf(await steward.functions.updateMember.invoke({ input: { ...key('E4'), expectedVersion: 3, values: { segment: 'X' } } })))
      .toEqual(['status:transition']);
    await create(steward, 'E4b', { region: 'EMEA' });
    expect(errorsOf(await steward.functions.setMemberStatus.invoke({ input: { ...key('E4b'), expectedVersion: 1, status: 'blocked' } })))
      .toEqual(['status:transition']);
  });

  test('scope matching ignores case and stores the canonical reference code', async () => {
    await grant('steward.lower@example.com', 'steward', { model: m, scope1: 'emea' });
    const lower = await signInAs('steward.lower@example.com');
    expect(errorsOf(await create(lower, 'L1', { region: 'EMEA' }))).toEqual([]);
    expect(errorsOf(await create(lower, 'L2', { region: 'emea' }))).toEqual([]);
    expect(await admin.functions.getMember.invoke({ input: key('L2') })).toMatchObject({ values: { region: 'EMEA' } });
    expect(errorsOf(await lower.functions.updateMember.invoke({ input: { ...key('L1'), expectedVersion: 1, values: { segment: 'Mid' } } }))).toEqual([]);
  });

  test('duplicate member code is a field error', async () => {
    await create(steward, 'D1', { region: 'EMEA' });
    expect(errorsOf(await create(steward, 'D1', { region: 'EMEA' }))).toEqual(['code:duplicate']);
  });

  test('reference to retired or missing Region is a field error', async () => {
    expect(errorsOf(await create(admin, 'R1', { region: 'OLD' }))).toEqual(['region:reference']);
    expect(errorsOf(await create(admin, 'R2', { region: 'XX' }))).toEqual(['region:reference']);
  });

  test('too-long text and over-precise decimal are rejected through the save function; nothing is written', async () => {
    const r = await create(steward, 'E5', { region: 'EMEA', segment: 'x'.repeat(21), revenue: '1.12345' });
    expect(errorsOf(r)).toEqual(['revenue:precision', 'segment:tooLong']); // attribute display order
    expect(await admin.functions.getMember.invoke({ input: key('E5') })).toBeNull();
  });

  test('38-digit decimal round-trips through createMember and getMember', async () => {
    const revenue = '1234567890123456789012345678901234.5678';
    expect((await create(steward, 'E6', { region: 'EMEA', revenue })).ok).toBe(true);
    expect((await steward.functions.getMember.invoke({ input: key('E6') }))?.values.revenue).toBe(revenue);
  });

  test('search, filter and sort', async () => {
    const tok = uniqueCode('acme');
    for (const [code, name, revenue] of [['S1', `${tok} One`, '9'], ['S2', `${tok} Two`, '30'], ['S3', 'Other', '20'], ['S4', `${tok} Draft`, '40']] as const) {
      await create(steward, code, { region: 'EMEA', revenue }, name);
      if (code !== 'S4') await steward.functions.setMemberStatus.invoke({ input: { ...key(code), expectedVersion: 1, status: 'active' } });
    }
    const page = await steward.functions.queryMembers.invoke({ input: {
      modelCode: m, entityCode: 'Customer', search: tok, filters: [{ field: 'status', op: 'eq', value: 'active' }],
      orderBy: [{ field: 'revenue', dir: 'desc' }], pageSize: 50 } });
    expect(page.rows.map((r) => r.code)).toEqual(['S2', 'S1']);
    expect(page.nextCursor).toBeNull();
  });

  test('search matches the start of code or name; a leading * matches anywhere', async () => {
    const tok = uniqueCode('pfx');
    await create(steward, `${tok}-A`, { region: 'EMEA' }, 'Plain name');
    await create(steward, 'PX2', { region: 'EMEA' }, `${tok} Holding`);
    await create(steward, 'PX3', { region: 'EMEA' }, `Müller ${tok}`);
    const codes = async (search: string) => (await steward.functions.queryMembers.invoke({ input: {
      modelCode: m, entityCode: 'Customer', search, filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 50 } })).rows.map((r) => r.code);
    expect((await codes(tok)).sort()).toEqual([`${tok}-A`, 'PX2'].sort());
    expect((await codes(`*${tok}`)).sort()).toEqual([`${tok}-A`, 'PX2', 'PX3'].sort());
    expect(await codes('*')).toContain('PX3');
  });

  test('reader can query but not write', async () => {
    const page = await reader.functions.queryMembers.invoke({ input: { modelCode: m, entityCode: 'Customer', filters: [], orderBy: [], pageSize: 500 } });
    expect(page.rows.map((r) => r.values.region)).toEqual(expect.arrayContaining(['EMEA', 'APAC']));
    await expect(create(reader, 'X9', { region: 'EMEA' })).rejects.toThrow(/forbidden/i);
  });

  test('history lists every version with channel and changedBy', async () => {
    await create(steward, 'E7', { region: 'EMEA' });
    await steward.functions.updateMember.invoke({ input: { ...key('E7'), expectedVersion: 1, values: { segment: 'Mid' }, channel: 'ui' } });
    await admin.functions.setMemberStatus.invoke({ input: { ...key('E7'), expectedVersion: 2, status: 'active', channel: 'ui' } });
    const h = await steward.functions.getMemberHistory.invoke({ input: key('E7') });
    expect(h.map((e) => [e.version, e.status, e.channel, e.changedBy, e.values.segment])).toEqual([
      [3, 'active', 'ui', 'admin@example.com', 'Mid'],
      [2, 'draft', 'ui', 'steward.emea@example.com', 'Mid'],
      [1, 'draft', 'api', 'steward.emea@example.com', 'SMB'],
    ]);
  });

  test('history and row change are atomic', async () => {
    await create(steward, 'E8', { region: 'EMEA' });
    await (await sqlAdmin()).request().input('m', m).query(
      `INSERT INTO mdm.MemberHistory (modelCode, entityCode, memberCode, version, status, [values], changedBy, channel)
       VALUES (@m, 'Customer', 'E8', 2, 'draft', '{}', 'test', 'api')`);
    await expect(steward.functions.updateMember.invoke({ input: { ...key('E8'), expectedVersion: 1, values: { segment: 'Y' } } })).rejects.toThrow();
    expect(await steward.functions.getMember.invoke({ input: key('E8') })).toMatchObject({ version: 1, values: { segment: 'SMB' } });
  });

  test('no Rayfin data path reaches MDM tables', async () => {
    const data = admin.data as unknown as Record<string, { select: (f: string[]) => { execute: () => Promise<unknown> } } | undefined>;
    await expect((async () => data.Customer!.select(['id']).execute())()).rejects.toThrow();
    await expect((async () => data.Region!.select(['id']).execute())()).rejects.toThrow();
  });
});

describe('updateMembers', () => {
  const batch = (c: TestClient, rows: { code: string; expectedVersion: number; values?: Record<string, MemberValue> }[], entityCode = 'Customer') =>
    c.functions.updateMembers.invoke({ input: { modelCode: m, entityCode, rows } });

  test('saves good rows and reports bad ones', async () => {
    await create(steward, 'B1', { region: 'EMEA' });
    await create(steward, 'B2', { region: 'EMEA' });
    const r = await batch(steward, [{ code: 'B1', expectedVersion: 1, values: { segment: 'ENT' } }, { code: 'B2', expectedVersion: 1, values: { revenue: 'abc' } }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value[0]).toMatchObject({ code: 'B1', ok: true, member: { version: 2, values: { segment: 'ENT' } } });
    expect(r.value[1]).toMatchObject({ code: 'B2', ok: false, errors: [{ field: 'revenue', code: 'type' }] });
    expect(r.value[1].ok || r.value[1].errors).toHaveLength(1);
    expect(await steward.functions.getMember.invoke({ input: key('B2') })).toMatchObject({ version: 1 });
  });

  test('history records channel api unless the caller says grid', async () => {
    await create(steward, 'B5', { region: 'EMEA' });
    await create(steward, 'B6', { region: 'EMEA' });
    const send = (code: string, expectedVersion: number, channel?: string) =>
      steward.functions.updateMembers.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [{ code, expectedVersion, values: { segment: `V${expectedVersion}` } }], channel: channel as never } });
    expect((await send('B5', 1)).ok).toBe(true);
    expect((await send('B6', 1, 'grid')).ok).toBe(true);
    expect((await send('B5', 2, 'ui')).ok).toBe(true);
    const latest = async (code: string) => (await steward.functions.getMemberHistory.invoke({ input: key(code) }))[0];
    expect(await latest('B6')).toMatchObject({ version: 2, channel: 'grid' });
    const b5 = await steward.functions.getMemberHistory.invoke({ input: key('B5') });
    expect(b5.slice(0, 2)).toMatchObject([{ version: 3, channel: 'api' }, { version: 2, channel: 'api' }]);
  });

  test('stale version is a row conflict', async () => {
    const r = await batch(steward, [{ code: 'B1', expectedVersion: 1, values: { segment: 'X' } }]);
    expect(r.ok && r.value).toMatchObject([{ code: 'B1', ok: false, errors: [{ field: null, code: 'conflict', message: 'Someone else changed this member' }] }]);
  });

  test("row outside the caller's scope is a row error, not a rejection", async () => {
    await create(steward, 'B3', { region: 'EMEA' });
    expect((await admin.functions.updateMember.invoke({ input: { ...key('B3'), expectedVersion: 1, values: { region: 'APAC' } } })).ok).toBe(true);
    const r = await batch(steward, [
      { code: 'B3', expectedVersion: 2, values: { segment: 'X' } },
      { code: 'NOPE', expectedVersion: 1, values: { segment: 'X' } },
      { code: 'B1', expectedVersion: 2, values: { segment: 'Y' } },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [outOfScope, missing, good] = r.value;
    expect(outOfScope).toMatchObject({ code: 'B3', ok: false, errors: [{ field: null, code: 'invalid', message: 'You cannot change this member' }] });
    expect(missing).toEqual({ ...outOfScope, code: 'NOPE' }); // no existence oracle
    expect(good).toMatchObject({ code: 'B1', ok: true, member: { version: 3 } });
  });

  test('more than 500 rows is refused', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => ({ code: `Z${i}`, expectedVersion: 1, values: {} }));
    const r = await batch(steward, rows);
    expect(r.ok).toBe(false);
    expect(errorsOf(r)).toEqual(['rows:invalid']);
  });

  test('a malformed row refuses the whole call before anything is written', async () => {
    const before = await steward.functions.getMember.invoke({ input: key('B1') });
    for (const bad of [null, { expectedVersion: 1 }, { code: 7, expectedVersion: 1 }]) {
      const r = await batch(steward, [{ code: 'B1', expectedVersion: before!.version, values: { segment: 'M' } }, bad as never]);
      expect(errorsOf(r)).toEqual(['rows:invalid']);
    }
    expect(await steward.functions.getMember.invoke({ input: key('B1') })).toMatchObject({ version: before!.version });
  });

  test('an unexpected failure on one row is a row error; the other rows still save', async () => {
    const before = await steward.functions.getMember.invoke({ input: key('B1') });
    const r = await batch(steward, [
      { code: 'X'.repeat(5000), expectedVersion: 1, values: { segment: 'M' } }, // longer than any code column: the driver throws
      { code: 'B1', expectedVersion: before!.version, values: { segment: 'M' } },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value[0]).toMatchObject({ ok: false, errors: [{ field: null, code: 'invalid', message: 'Could not be saved, try again' }] });
    expect(r.value[1]).toMatchObject({ code: 'B1', ok: true, member: { version: before!.version + 1 } });
  });

  test('approval entity refuses the whole call', async () => {
    await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Supplier', name: 'Supplier', isReference: false } });
    await (await sqlAdmin()).request().input('m', m).query(
      `UPDATE e SET editMode = 'approval' FROM mdm.Entity e JOIN mdm.Model mo ON mo.id = e.modelId WHERE mo.code = @m AND e.code = 'Supplier'`);
    const sk = { modelCode: m, entityCode: 'Supplier', code: 'S1' };
    expect(errorsOf(await admin.functions.createMember.invoke({ input: { ...sk, values: {} } }))).toEqual(['null:approvalRequired']);
    expect(errorsOf(await admin.functions.updateMember.invoke({ input: { ...sk, expectedVersion: 1, values: {} } }))).toEqual(['null:approvalRequired']);
    expect(errorsOf(await batch(admin, [{ code: 'S1', expectedVersion: 1, values: {} }], 'Supplier'))).toEqual(['null:approvalRequired']);
    expect(errorsOf(await admin.functions.setMemberStatus.invoke({ input: { ...sk, expectedVersion: 1, status: 'active' } }))).toEqual(['null:approvalRequired']);
  });

  test('an open change request marks the member pending', async () => {
    const db = await sqlAdmin();
    await db.request().query(`INSERT INTO [${m}].[Supplier] (code) VALUES ('E1')`);
    const id = (await db.request().input('m', m).query<{ id: string }>(
      `INSERT INTO mdm.ChangeRequest (modelCode, entityCode, memberCode, kind, proposed, baseVersion, requestedBy)
       OUTPUT INSERTED.id VALUES (@m, 'Supplier', 'E1', 'update', '{}', 1, 'steward.emea@example.com')`)).recordset[0].id;
    const sk = { modelCode: m, entityCode: 'Supplier', code: 'E1' };
    expect((await reader.functions.getMember.invoke({ input: sk }))?.pending).toEqual({ requestId: null, mine: false });
    const page = await reader.functions.queryMembers.invoke({ input: { modelCode: m, entityCode: 'Supplier', filters: [], orderBy: [], pageSize: 500 } });
    expect(page.rows.map((r) => r.pending)).toEqual([{ requestId: null, mine: false }]);
    expect((await steward.functions.getMember.invoke({ input: sk }))?.pending).toEqual({ requestId: id, mine: true });
    // Direct entities never carry the key.
    expect(await steward.functions.getMember.invoke({ input: key('B1') })).not.toHaveProperty('pending');
  });

  test('reader is rejected', async () => {
    await expect(batch(reader, [{ code: 'B1', expectedVersion: 3, values: { segment: 'R' } }])).rejects.toThrow(/Forbidden/);
  });
});
