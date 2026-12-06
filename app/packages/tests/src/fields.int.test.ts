import { beforeAll, describe, expect, test } from 'vitest';
import sql from 'mssql';
import type { FieldAccess, FieldError, MemberQuery, MemberValue, Result, Role } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;
let stewardApac: TestClient;
let reader: TestClient;
let both: TestClient;
let mover: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const key = (code: string, entityCode = 'Customer') => ({ modelCode: m, entityCode, code });
const query = (c: TestClient, q: Partial<MemberQuery> = {}) =>
  c.functions.queryMembers.invoke({ input: { modelCode: m, entityCode: 'Customer', filters: [], orderBy: [], pageSize: 500, ...q } });

/** Sets (or with null removes) a field rule directly; setFieldAccess arrives in a later task. */
async function setRule(attributeCode: string, role: Role, access: FieldAccess | null): Promise<void> {
  await (await sqlAdmin()).request()
    .input('m', sql.NVarChar(64), m).input('a', sql.NVarChar(64), attributeCode).input('r', sql.NVarChar(20), role)
    .input('x', sql.NVarChar(5), access)
    .query(`DECLARE @id uniqueidentifier = (SELECT a.id FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId
              JOIN mdm.Model mo ON mo.id = e.modelId WHERE mo.code = @m AND e.code = 'Customer' AND a.code = @a);
            DELETE FROM mdm.AttributePermission WHERE attributeId = @id AND role = @r;
            IF @x IS NOT NULL INSERT INTO mdm.AttributePermission (attributeId, role, access) VALUES (@id, @r, @x);`);
}

async function withRule(attributeCode: string, role: Role, access: FieldAccess | null, fn: () => Promise<void>): Promise<void> {
  await setRule(attributeCode, role, access);
  try { await fn(); } finally { await setRule(attributeCode, 'steward', 'write'); }
}

async function create(c: TestClient, code: string, values: Record<string, MemberValue>, entityCode = 'Customer') {
  return c.functions.createMember.invoke({ input: { ...key(code, entityCode), name: null, values } });
}

beforeAll(async () => {
  m = uniqueCode('fld');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  expect((await admin.functions.createModel.invoke({ input: { code: m, name: 'Fields' } })).ok).toBe(true);
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Region', name: 'Region', isReference: true } });
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Secret', name: 'Secret', isReference: false } });
  const add = (a: Record<string, unknown>, entityCode = 'Customer') =>
    admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode, attribute: attr(a) } });
  for (const r of [
    await add({ code: 'region', dataType: 'reference', mandatory: true, reference: { modelCode: m, entityCode: 'Region' } }),
    await add({ code: 'salary', name: 'Salary', dataType: 'decimal', precision: 18, scale: 2, isSensitive: true }),
    await add({ code: 'note', dataType: 'text', length: 50 }),
    await add({ code: 'partner', dataType: 'reference', isSensitive: true, reference: { modelCode: m, entityCode: 'Region' } }),
    await add({ code: 'pin', name: 'PIN', dataType: 'text', length: 10, mandatory: true, isSensitive: true }, 'Secret'),
  ]) expect(r.ok).toBe(true);
  expect((await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['region', null, null] } })).ok).toBe(true);
  await (await sqlAdmin()).request().query(`INSERT INTO [${m}].[Region] (code, status) VALUES ('EMEA', 'active'), ('APAC', 'active'), ('OLD', 'retired')`);
  await grant('steward.emea@example.com', 'steward', { model: m, scope1: 'EMEA' });
  await grant('steward.apac@example.com', 'steward', { model: m, scope1: 'APAC' });
  await grant('reader@example.com', 'readonly', { model: m });
  await grant('steward.both@example.com', 'steward', { model: m, scope1: 'EMEA' });
  await grant('steward.both@example.com', 'readonly', { model: m });
  // salary writable on EMEA rows (steward rule) but not on APAC rows (administrator default for sensitive: none).
  await grant('mover@example.com', 'steward', { model: m, scope1: 'EMEA' });
  await grant('mover@example.com', 'administrator', { model: m, scope1: 'APAC' });
  await setRule('salary', 'steward', 'write');
  await setRule('note', 'readonly', 'none');
  steward = await signInAs('steward.emea@example.com');
  stewardApac = await signInAs('steward.apac@example.com');
  reader = await signInAs('reader@example.com');
  both = await signInAs('steward.both@example.com');
  mover = await signInAs('mover@example.com');
  expect(errorsOf(await create(steward, 'E1', { region: 'EMEA', salary: '100.00', note: 'hello' }))).toEqual([]);
  expect(errorsOf(await create(stewardApac, 'A1', { region: 'APAC', salary: '200.00', note: 'hi' }))).toEqual([]);
});

describe('field access on members', () => {
  test('sensitive values are hidden by default', async () => {
    expect((await steward.functions.getMember.invoke({ input: key('E1') }))?.values.salary).toBe('100.00');
    for (const c of [reader, admin]) {
      const row = await c.functions.getMember.invoke({ input: key('E1') });
      expect(row?.values.salary).toBeUndefined();
      expect(Object.hasOwn(row!.values, 'salary')).toBe(false);
      expect(row?.masked).toContain('salary');
    }
  });

  test('per-row field access follows the scope that grants it', async () => {
    const rows = (await query(both, { filters: [{ field: 'code', op: 'in', value: ['E1', 'A1'] }], orderBy: [{ field: 'code', dir: 'asc' }] })).rows;
    expect(rows.map((r) => [r.code, r.values.salary, r.masked])).toEqual([['A1', undefined, ['salary', 'note', 'partner']], ['E1', '100.00', ['partner']]]);
    expect(await both.functions.getMember.invoke({ input: key('E1') })).toMatchObject({ values: { salary: '100.00' }, masked: ['partner'] });
    const a1 = await both.functions.getMember.invoke({ input: key('A1') });
    expect([a1?.values.salary, a1?.masked]).toEqual([undefined, ['salary', 'note', 'partner']]); // readonly group hides note too
    expect((await both.functions.getMemberHistory.invoke({ input: key('E1') }))[0]).toMatchObject({ values: { salary: '100.00' }, masked: ['partner'] });
    const h = (await both.functions.getMemberHistory.invoke({ input: key('A1') }))[0];
    expect([h.values.salary, h.masked]).toEqual([undefined, ['salary', 'note', 'partner']]);
  });

  test('filter, isNull, in and sort on a hidden field are refused', async () => {
    for (const c of [reader, both]) {
      await expect(query(c, { filters: [{ field: 'salary', op: 'isNull', value: true }] })).rejects.toThrow(/Forbidden: field salary/);
      await expect(query(c, { filters: [{ field: 'salary', op: 'in', value: ['100.00'] }] })).rejects.toThrow(/Forbidden: field salary/);
      await expect(query(c, { filters: [{ field: 'salary', op: 'gt', value: '1' }] })).rejects.toThrow(/Forbidden: field salary/);
      await expect(query(c, { orderBy: [{ field: 'salary', dir: 'asc' }] })).rejects.toThrow(/Forbidden: field salary/);
    }
    // Readable in every group: allowed.
    expect((await query(steward, { filters: [{ field: 'salary', op: 'gt', value: '1' }], orderBy: [{ field: 'salary', dir: 'asc' }] })).rows
      .map((r) => r.code)).toEqual(['E1']);
  });

  test('override none hides a normal field', async () => {
    const row = await reader.functions.getMember.invoke({ input: key('E1') });
    expect(row?.values.note).toBeUndefined();
    expect(row?.masked).toEqual(['salary', 'note', 'partner']);
    await expect(query(reader, { filters: [{ field: 'note', op: 'eq', value: 'hello' }] })).rejects.toThrow(/Forbidden: field note/);
  });

  test('writing a hidden field is refused', async () => {
    await withRule('salary', 'steward', 'read', async () => {
      const r = await steward.functions.updateMember.invoke({ input: { ...key('E1'), expectedVersion: 1, values: { salary: '1' } } });
      expect(errorsOf(r)).toEqual(['salary:forbiddenField']);
      expect(r.ok ? '' : r.errors[0].message).toBe("Salary can't be changed with your access");
    });
    expect(errorsOf(await create(admin, 'X1', { region: 'EMEA', salary: '5' }))).toEqual(['salary:forbiddenField']);
    expect(await admin.functions.getMember.invoke({ input: key('X1') })).toBeNull();
  });

  test('update keeps hidden values', async () => {
    await withRule('salary', 'steward', 'none', async () => {
      const cur = (await steward.functions.getMember.invoke({ input: key('E1') }))!;
      expect(cur.masked).toContain('salary');
      const r = await steward.functions.updateMember.invoke({ input: { ...key('E1'), expectedVersion: cur.version, values: { note: 'changed' } } });
      expect(errorsOf(r)).toEqual([]);
    });
    const db = (await (await sqlAdmin()).request().query(`SELECT CONVERT(nvarchar(60), salary) AS salary, note FROM [${m}].[Customer] WHERE code = 'E1'`)).recordset[0];
    expect(db).toEqual({ salary: '100.00', note: 'changed' });
  });

  test('create with an unwritable mandatory field', async () => {
    const r = await create(steward, 'S1', {}, 'Secret');
    expect(errorsOf(r)).toEqual(['pin:required']);
    expect(r.ok ? '' : r.errors[0].message).toBe('Only someone with access to PIN can create this member');
  });

  test('returned row after save is masked', async () => {
    const cur = (await admin.functions.getMember.invoke({ input: key('E1') }))!;
    const r = await admin.functions.updateMember.invoke({ input: { ...key('E1'), expectedVersion: cur.version, values: { note: 'by admin' } } });
    expect(r.ok && [Object.hasOwn(r.value.values, 'salary'), r.value.masked, r.value.values.note]).toEqual([false, ['salary', 'partner'], 'by admin']);
    const c = await create(admin, 'E2', { region: 'EMEA' });
    expect(c.ok && c.value.masked).toEqual(['salary', 'partner']);
  });

  test('history never shows hidden values', async () => {
    const h = await reader.functions.getMemberHistory.invoke({ input: key('E1') });
    expect(h.length).toBeGreaterThan(1);
    for (const e of h) {
      expect(Object.hasOwn(e.values, 'salary')).toBe(false);
      expect(JSON.stringify(e)).not.toContain('100.00');
      expect(e.masked).toEqual(['salary', 'note', 'partner']);
    }
    // Stored history stays complete.
    const stored = (await (await sqlAdmin()).request().input('m', sql.NVarChar(64), m)
      .query(`SELECT [values] FROM mdm.MemberHistory WHERE modelCode = @m AND entityCode = 'Customer' AND memberCode = 'E1' AND version = 1`)).recordset[0];
    expect(JSON.parse(stored.values)).toMatchObject({ salary: '100.00' });
  });

  test('a hidden reference value is no oracle: retired target gives forbiddenField either way', async () => {
    expect(errorsOf(await create(steward, 'P1', { region: 'EMEA' }))).toEqual([]);
    expect(errorsOf(await create(steward, 'P2', { region: 'EMEA' }))).toEqual([]);
    await (await sqlAdmin()).request().query(`UPDATE [${m}].[Customer] SET partner = 'OLD' WHERE code = 'P1'`);
    for (const code of ['P1', 'P2']) {
      const r = await steward.functions.updateMember.invoke({ input: { ...key(code), expectedVersion: 1, values: { partner: 'OLD' } } });
      expect(errorsOf(r)).toEqual(['partner:forbiddenField']);
    }
  });

  test('sending a hidden field with its stored value is still refused', async () => {
    await withRule('salary', 'steward', 'read', async () => {
      const cur = (await steward.functions.getMember.invoke({ input: key('E1') }))!;
      expect(cur.values.salary).toBe('100.00');
      const r = await steward.functions.updateMember.invoke({ input: { ...key('E1'), expectedVersion: cur.version, values: { salary: '100.00' } } });
      expect(errorsOf(r)).toEqual(['salary:forbiddenField']);
    });
  });

  test('a field must be writable on both the stored and the new row scope', async () => {
    expect(errorsOf(await create(stewardApac, 'M1', { region: 'APAC' }))).toEqual([]);
    const toEmea = await mover.functions.updateMember.invoke({ input: { ...key('M1'), expectedVersion: 1, values: { region: 'EMEA', salary: '7' } } });
    expect(errorsOf(toEmea)).toEqual(['salary:forbiddenField']);
    expect(errorsOf(await create(mover, 'M2', { region: 'EMEA', salary: '8' }))).toEqual([]);
    const toApac = await mover.functions.updateMember.invoke({ input: { ...key('M2'), expectedVersion: 1, values: { region: 'APAC', salary: '9' } } });
    expect(errorsOf(toApac)).toEqual(['salary:forbiddenField']);
    expect(errorsOf(await mover.functions.updateMember.invoke({ input: { ...key('M1'), expectedVersion: 1, values: { region: 'EMEA' } } }))).toEqual([]);
  });

  test('setMemberStatus keeps hidden values and returns a masked row', async () => {
    const cur = (await admin.functions.getMember.invoke({ input: key('E1') }))!;
    const r = await admin.functions.setMemberStatus.invoke({ input: { ...key('E1'), expectedVersion: cur.version, status: 'active' } });
    expect(r.ok && [r.value.status, Object.hasOwn(r.value.values, 'salary')]).toEqual(['active', false]);
    const db = (await (await sqlAdmin()).request().query(`SELECT CONVERT(nvarchar(60), salary) AS salary FROM [${m}].[Customer] WHERE code = 'E1'`)).recordset[0];
    expect(db.salary).toBe('100.00');
  });
});
