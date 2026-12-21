import { beforeAll, describe, expect, test } from 'vitest';
import sql from 'mssql';
import type { AccessGrant, FieldError, GrantInput, Result } from '@rayfin-app/shared';
import { loadCaller } from '../../functions/src/db.js';
import { signInAs, userId, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

let m: string;     // crm-like model, administered by madmin
let geo: string;   // dimension model madmin can't read
let other: string; // model outside madmin's reach
let admin: TestClient;
let madmin: TestClient;
let steward: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const g = (x: Partial<GrantInput> & Pick<GrantInput, 'userEmail'>): GrantInput =>
  ({ role: 'steward', modelCode: m, entityCode: null, scopes: [null, null, null], ...x });
const value = <T>(r: Result<T>): T => {
  expect(errorsOf(r)).toEqual([]);
  return (r as { value: T }).value;
};

async function logFor(email: string) {
  return (await (await sqlAdmin()).request().input('e', sql.NVarChar(254), `%"userEmail":"${email}"%`)
    .query<{ byEmail: string; action: string; before: string; after: string }>(
      `SELECT byEmail, action, [before], [after] FROM mdm.SecurityLog WHERE [before] LIKE @e OR [after] LIKE @e ORDER BY id`)).recordset
    .map((r) => ({ ...r, before: JSON.parse(r.before), after: JSON.parse(r.after) }));
}

beforeAll(async () => {
  m = uniqueCode('sec');
  geo = uniqueCode('geo');
  other = uniqueCode('oth');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  for (const code of [m, geo, other]) expect((await admin.functions.createModel.invoke({ input: { code, name: code } })).ok).toBe(true);
  await admin.functions.createEntity.invoke({ input: { modelCode: geo, code: 'Region', name: 'Region', isReference: true } });
  await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } });
  for (const a of [
    { code: 'region', dataType: 'reference', reference: { modelCode: geo, entityCode: 'Region' } },
    { code: 'note', dataType: 'text', length: 50 },
    { code: 'salary', dataType: 'decimal', precision: 18, scale: 2, isSensitive: true },
  ]) expect(errorsOf(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr(a) } }))).toEqual([]);
  expect((await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Customer', scopeAttrs: ['region', null, null] } })).ok).toBe(true);
  await (await sqlAdmin()).request().query(`INSERT INTO [${geo}].[Region] (code, name, status)
    VALUES ('EMEA', 'Europe', 'active'), ('APAC', 'Asia', 'active'), ('OLD', 'Old', 'retired')`);
  await grant('secadmin@example.com', 'administrator', { model: m });
  await grant('secsteward@example.com', 'steward', { model: m });
  madmin = await signInAs('secadmin@example.com');
  steward = await signInAs('secsteward@example.com');
});

describe('security functions', () => {
  test('global admin grants, updates and revokes; each writes a log entry', async () => {
    const created = value(await admin.functions.grantAccess.invoke({ input: g({ userEmail: 'cycle@example.com', entityCode: 'Customer', scopes: ['EMEA', null, null] }) }));
    expect(created).toMatchObject({ userEmail: 'cycle@example.com', role: 'steward', modelCode: m, entityCode: 'Customer', scopes: ['EMEA', null, null], grantedBy: 'admin@example.com', inherited: false });
    expect(created.grantedAt).toBeTruthy();
    const updated = value(await admin.functions.updateAccess.invoke({ input: { ...g({ userEmail: 'cycle@example.com', role: 'readonly', entityCode: 'Customer' }), id: created.id } }));
    expect(updated).toMatchObject({ id: created.id, role: 'readonly', scopes: [null, null, null], grantedBy: 'admin@example.com' });
    expect(value(await admin.functions.revokeAccess.invoke({ input: { id: created.id } }))).toBeNull();
    expect((await admin.functions.listAccess.invoke({ input: { modelCode: m, entityCode: 'Customer' } })).map((x) => x.id)).not.toContain(created.id);
    const log = await logFor('cycle@example.com');
    expect(log.map((x) => [x.byEmail, x.action, x.before?.role ?? null, x.after?.role ?? null])).toEqual([
      ['admin@example.com', 'grant', null, 'steward'],
      ['admin@example.com', 'update', 'steward', 'readonly'],
      ['admin@example.com', 'revoke', 'readonly', null],
    ]);
  });

  test('model admin manages inside their model only', async () => {
    const own = value(await madmin.functions.grantAccess.invoke({ input: g({ userEmail: 'inside@example.com' }) }));
    expect(own).toMatchObject({ modelCode: m, grantedBy: 'secadmin@example.com' });
    for (const input of [g({ userEmail: 'x@example.com', modelCode: other }), g({ userEmail: 'x@example.com', modelCode: null }),
      g({ userEmail: 'x@example.com', role: 'administrator', modelCode: null })]) {
      await expect(madmin.functions.grantAccess.invoke({ input })).rejects.toThrow(/Forbidden/);
    }
    // Both the old and the new target must be in reach.
    await expect(madmin.functions.updateAccess.invoke({ input: { ...g({ userEmail: 'inside@example.com', modelCode: other }), id: own.id } })).rejects.toThrow(/Forbidden/);
    const outside = value(await admin.functions.grantAccess.invoke({ input: g({ userEmail: 'outside@example.com', modelCode: other }) }));
    // A grant out of reach answers like an unknown one: no existence oracle.
    expect(errorsOf(await madmin.functions.updateAccess.invoke({ input: { ...g({ userEmail: 'outside@example.com' }), id: outside.id } }))).toEqual(['id:invalid']);
    expect(errorsOf(await madmin.functions.revokeAccess.invoke({ input: { id: outside.id } }))).toEqual(['id:invalid']);
  });

  test('unmanageable grant looks like an unknown one', async () => {
    const outside = value(await admin.functions.grantAccess.invoke({ input: g({ userEmail: 'oracle@example.com', modelCode: other }) }));
    const hidden = await madmin.functions.revokeAccess.invoke({ input: { id: outside.id } });
    const unknown = await madmin.functions.revokeAccess.invoke({ input: { id: '00000000-0000-0000-0000-000000000001' } });
    expect(hidden).toEqual(unknown);
    expect(errorsOf(unknown)).toEqual(['id:invalid']);
  });

  test('a global grant has no scope; a model-wide one keeps it', async () => {
    const global = await admin.functions.grantAccess.invoke({ input: g({ userEmail: 'globscope@example.com', modelCode: null, scopes: ['EMEA', null, null] }) });
    expect(errorsOf(global)).toEqual(['scope1:invalid']);
    expect(!global.ok && global.errors[0].message).toBe('A global grant has no scope');
    expect(errorsOf(await admin.functions.grantAccess.invoke({ input: g({ userEmail: 'modelscope@example.com', scopes: ['EMEA', null, null] }) }))).toEqual([]);
  });

  test('a cross-model move is logged under both models', async () => {
    const created = value(await admin.functions.grantAccess.invoke({ input: g({ userEmail: 'mover@example.com' }) }));
    value(await admin.functions.updateAccess.invoke({ input: { ...g({ userEmail: 'mover@example.com', modelCode: geo }), id: created.id } }));
    const r = await (await sqlAdmin()).request().query<{ modelCode: string }>(
      `SELECT modelCode FROM mdm.SecurityLog WHERE action = 'update' AND [after] LIKE '%"userEmail":"mover@example.com"%' ORDER BY id`);
    expect(r.recordset.map((x) => x.modelCode).sort()).toEqual([m, geo].sort());
  });

  test('model admin may grant administrator on their model', async () => {
    const r = value(await madmin.functions.grantAccess.invoke({ input: g({ userEmail: 'deputy@example.com', role: 'administrator' }) }));
    expect(r).toMatchObject({ role: 'administrator', modelCode: m, entityCode: null });
  });

  test('last global administrator cannot be revoked', async () => {
    const db = await sqlAdmin();
    // Leave exactly one global administrator row (admin@example.com). This deletes rows other files share; safe only
    // because int files run serially (fileParallelism: false) and each file's beforeAll re-grants what it needs.
    await db.request().query(`DELETE FROM mdm.RoleAssignment WHERE role = 'administrator' AND modelCode IS NULL AND entityCode IS NULL
      AND id <> (SELECT TOP (1) id FROM mdm.RoleAssignment WHERE userEmail = 'admin@example.com' AND role = 'administrator' AND modelCode IS NULL AND entityCode IS NULL)`);
    const last = (await admin.functions.listAccess.invoke({ input: { modelCode: null, entityCode: null } })).filter((x) => x.role === 'administrator');
    expect(last).toHaveLength(1);
    expect(errorsOf(await admin.functions.revokeAccess.invoke({ input: { id: last[0].id } }))).toEqual(['null:lastAdmin']);
    expect(errorsOf(await admin.functions.updateAccess.invoke({ input: { ...g({ userEmail: 'admin@example.com', modelCode: null }), id: last[0].id } })))
      .toEqual(['null:lastAdmin']);
    expect((await admin.functions.listAccess.invoke({ input: { modelCode: null, entityCode: null } })).filter((x) => x.role === 'administrator')).toEqual(last);
  });

  test('model admin cannot remove the last model administrator, a global admin can', async () => {
    const p = uniqueCode('own');
    expect((await admin.functions.createModel.invoke({ input: { code: p, name: p } })).ok).toBe(true);
    await grant('solo@example.com', 'administrator', { model: p });
    const solo = await signInAs('solo@example.com');
    const row = (await solo.functions.listAccess.invoke({ input: { modelCode: p, entityCode: null } })).find((x) => x.userEmail === 'solo@example.com')!;
    expect(errorsOf(await solo.functions.revokeAccess.invoke({ input: { id: row.id } }))).toEqual(['null:lastAdmin']);
    expect(errorsOf(await solo.functions.updateAccess.invoke({ input: { ...g({ userEmail: 'solo@example.com', modelCode: p }), id: row.id } })))
      .toEqual(['null:lastAdmin']);
    expect(value(await admin.functions.revokeAccess.invoke({ input: { id: row.id } }))).toBeNull();
  });

  test('grant normalizes email and refuses duplicates and bad scope values', async () => {
    const input = g({ userEmail: ' Anna@Contoso.com ', entityCode: 'Customer', scopes: ['EMEA', null, null] });
    expect(value(await madmin.functions.grantAccess.invoke({ input })).userEmail).toBe('anna@contoso.com');
    expect(errorsOf(await madmin.functions.grantAccess.invoke({ input }))).toEqual(['null:duplicate']);
    for (const code of ['NOPE', 'OLD']) {
      expect(errorsOf(await madmin.functions.grantAccess.invoke({ input: { ...input, scopes: [code, null, null] } }))).toEqual(['scope1:reference']);
    }
    expect(errorsOf(await madmin.functions.grantAccess.invoke({ input: { ...input, scopes: [null, 'EMEA', null] } }))).toEqual(['scope2:invalid']);
    expect(errorsOf(await madmin.functions.grantAccess.invoke({ input: g({ userEmail: 'not-an-email', role: 'boss' as never }) })))
      .toEqual(['userEmail:invalid', 'role:invalid']);
    expect(errorsOf(await madmin.functions.grantAccess.invoke({ input: g({ userEmail: 'a@example.com', entityCode: 'Nope' }) }))).toEqual(['entityCode:invalid']);
    // Model-wide scope values are accepted as typed.
    expect(value(await madmin.functions.grantAccess.invoke({ input: g({ userEmail: 'anna@contoso.com', scopes: ['Anything', null, null] }) })).scopes)
      .toEqual(['Anything', null, null]);
  });

  test('listAccess marks inherited grants', async () => {
    await grant('entityonly@example.com', 'readonly', { model: m, entity: 'Customer' });
    const shape = (xs: AccessGrant[]) => xs.map((x) => `${x.userEmail}|${x.modelCode ?? '*'}|${x.entityCode ?? '*'}|${x.inherited}`);
    const onEntity = shape(await madmin.functions.listAccess.invoke({ input: { modelCode: m, entityCode: 'Customer' } }));
    expect(onEntity).toEqual(expect.arrayContaining([`entityonly@example.com|${m}|Customer|false`, `secadmin@example.com|${m}|*|true`, 'admin@example.com|*|*|true']));
    const onModel = shape(await madmin.functions.listAccess.invoke({ input: { modelCode: m, entityCode: null } }));
    expect(onModel).toEqual(expect.arrayContaining([`secadmin@example.com|${m}|*|false`, 'admin@example.com|*|*|true']));
    expect(onModel.some((x) => x.includes('|Customer|'))).toBe(false);
    const global = await admin.functions.listAccess.invoke({ input: { modelCode: null, entityCode: null } });
    expect(global.every((x) => x.modelCode === null && !x.inherited)).toBe(true);
    await expect(madmin.functions.listAccess.invoke({ input: { modelCode: null, entityCode: null } })).rejects.toThrow(/Forbidden/);
  });

  test('listScopeValues across models', async () => {
    expect(await madmin.functions.listScopeValues.invoke({ input: { modelCode: m, entityCode: 'Customer', dimension: 1 } }))
      .toEqual([{ code: 'APAC', name: 'Asia' }, { code: 'EMEA', name: 'Europe' }]);
    await expect(madmin.functions.getMember.invoke({ input: { modelCode: geo, entityCode: 'Region', code: 'EMEA' } })).rejects.toThrow(/Forbidden/);
  });

  test('field rules: set, reset, refuse write for readonly, refuse scope attribute', async () => {
    const ref = { modelCode: m, entityCode: 'Customer' };
    const rules = await madmin.functions.getFieldAccess.invoke({ input: ref });
    expect(rules.some((r) => r.attributeCode === 'region')).toBe(false);
    expect(rules.filter((r) => r.attributeCode === 'salary').map((r) => `${r.role}:${r.access}:${r.isDefault}`))
      .toEqual(['administrator:none:true', 'steward:none:true', 'requestor:none:true', 'approver:none:true', 'readonly:none:true']);
    expect(value(await madmin.functions.setFieldAccess.invoke({ input: { ...ref, attributeCode: 'note', role: 'readonly', access: 'none' } })))
      .toEqual({ attributeCode: 'note', role: 'readonly', access: 'none', isDefault: false });
    expect((await madmin.functions.getFieldAccess.invoke({ input: ref })).find((r) => r.attributeCode === 'note' && r.role === 'readonly'))
      .toEqual({ attributeCode: 'note', role: 'readonly', access: 'none', isDefault: false });
    expect(value(await madmin.functions.setFieldAccess.invoke({ input: { ...ref, attributeCode: 'note', role: 'readonly', access: null } })))
      .toEqual({ attributeCode: 'note', role: 'readonly', access: 'read', isDefault: true });
    expect(errorsOf(await madmin.functions.setFieldAccess.invoke({ input: { ...ref, attributeCode: 'note', role: 'readonly', access: 'write' } }))).toEqual(['access:invalid']);
    expect(errorsOf(await madmin.functions.setFieldAccess.invoke({ input: { ...ref, attributeCode: 'region', role: 'steward', access: 'read' } }))).toEqual(['attributeCode:invalid']);
    const log = (await (await sqlAdmin()).request().input('m', sql.NVarChar(64), m)
      .query<{ before: string; after: string }>(`SELECT [before], [after] FROM mdm.SecurityLog WHERE modelCode = @m AND action = 'fieldAccess' ORDER BY id`)).recordset;
    expect(log.map((x) => [JSON.parse(x.before), JSON.parse(x.after)])).toEqual([
      // beforeAll added salary as sensitive (logged since 2.0.1).
      [{ attributeCode: 'salary', isSensitive: false }, { attributeCode: 'salary', isSensitive: true }],
      [{ attributeCode: 'note', role: 'readonly', access: null }, { attributeCode: 'note', role: 'readonly', access: 'none' }],
      [{ attributeCode: 'note', role: 'readonly', access: 'none' }, { attributeCode: 'note', role: 'readonly', access: null }],
    ]);
  });

  test('non-admins get Forbidden on every security Function', async () => {
    const row = (await admin.functions.listAccess.invoke({ input: { modelCode: m, entityCode: null } })).find((x) => x.userEmail === 'secsteward@example.com')!;
    const ref = { modelCode: m, entityCode: 'Customer' };
    const f = steward.functions;
    const calls = [
      () => f.listAccess.invoke({ input: { modelCode: m, entityCode: null } }),
      () => f.grantAccess.invoke({ input: g({ userEmail: 'self@example.com' }) }),
      () => f.updateAccess.invoke({ input: { ...g({ userEmail: 'secsteward@example.com', role: 'administrator' }), id: row.id } }),
      () => f.revokeAccess.invoke({ input: { id: row.id } }),
      () => f.listScopeValues.invoke({ input: { ...ref, dimension: 1 } }),
      () => f.getFieldAccess.invoke({ input: ref }),
      () => f.setFieldAccess.invoke({ input: { ...ref, attributeCode: 'salary', role: 'steward', access: 'write' } }),
      () => f.getSecurityLog.invoke({ input: { modelCode: m } }),
      () => f.setOwners.invoke({ input: { modelCode: m, entityCode: null, owners: ['secsteward@example.com'] } }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(/Forbidden/);
  });

  test('security log pages newest first', async () => {
    const q = uniqueCode('log');
    expect((await admin.functions.createModel.invoke({ input: { code: q, name: q } })).ok).toBe(true);
    for (const u of ['l1', 'l2', 'l3']) value(await admin.functions.grantAccess.invoke({ input: g({ userEmail: `${u}@example.com`, modelCode: q }) }));
    const page = await admin.functions.getSecurityLog.invoke({ input: { modelCode: q } });
    expect(page.next).toBeNull();
    expect(page.entries.map((e) => [e.action, e.modelCode, (e.after as AccessGrant).userEmail])).toEqual([
      ['grant', q, 'l3@example.com'], ['grant', q, 'l2@example.com'], ['grant', q, 'l1@example.com'],
    ]);
    expect(page.entries[0].id).toBeGreaterThan(page.entries[1].id);
    const older = await admin.functions.getSecurityLog.invoke({ input: { modelCode: q, after: page.entries[0].id } });
    expect(older.entries.map((e) => e.id)).toEqual(page.entries.slice(1).map((e) => e.id));
    await expect(madmin.functions.getSecurityLog.invoke({ input: { modelCode: null } })).rejects.toThrow(/Forbidden/);
    expect((await madmin.functions.getSecurityLog.invoke({ input: { modelCode: m } })).entries.length).toBeGreaterThan(0);
  });
});

describe('identity binding', () => {
  const rows = async (email: string) => (await (await sqlAdmin()).request().input('e', sql.NVarChar(254), email)
    .query<{ userId: string | null; userEmail: string }>('SELECT userId, userEmail FROM mdm.RoleAssignment WHERE userEmail = @e')).recordset;
  // rayfin-local derives sub from the sign-in email, so email changes and reused emails call loadCaller directly.
  const bound = async (email: string, sub: string) => {
    await grant(email, 'readonly', { model: m });
    await loadCaller(await sqlApp(), { email, userId: sub });
  };

  test('first sign-in binds email grants to the user id', async () => {
    await grant('bind@example.com', 'readonly', { model: m });
    expect(await rows('bind@example.com')).toEqual([{ userId: null, userEmail: 'bind@example.com' }]);
    const c = await signInAs('bind@example.com');
    await c.functions.getCatalog.invoke({ input: {} });
    expect(await rows('bind@example.com')).toEqual([{ userId: await userId(c), userEmail: 'bind@example.com' }]);
  });

  test('first sign-in also stamps the user id on the email\'s pending requests', async () => {
    const sub = crypto.randomUUID();
    const db = await sqlAdmin();
    const req = (member: string, state: string, by: string) => db.request().input('m', m).input('c', member).input('s', state).input('by', by)
      .query<{ id: string }>(`INSERT INTO mdm.ChangeRequest (modelCode, entityCode, memberCode, kind, state, proposed, requestedBy)
        OUTPUT inserted.id VALUES (@m, 'E', @c, 'update', @s, '{}', @by)`).then((r) => r.recordset[0].id);
    const mine = await req('stamp1', 'pending', 'stamp@example.com');
    const decided = await req('stamp2', 'rejected', 'stamp@example.com');
    const others = await req('stamp3', 'pending', 'notstamp@example.com');
    await grant('stamp@example.com', 'readonly', { model: m });
    await loadCaller(await sqlApp(), { email: 'stamp@example.com', userId: sub });
    const ids = async (id: string) => (await db.request().input('id', id).query<{ v: string | null }>('SELECT requestedById v FROM mdm.ChangeRequest WHERE id = @id')).recordset[0].v;
    expect([await ids(mine), await ids(decided), await ids(others)]).toEqual([sub, null, null]);
  });

  test('roles follow the user id after an email change', async () => {
    const sub = crypto.randomUUID();
    await bound('before@example.com', sub);
    const caller = await loadCaller(await sqlApp(), { email: 'after@example.com', userId: sub });
    expect(caller).toMatchObject({ email: 'after@example.com', assignments: [{ role: 'readonly', modelCode: m }] });
    expect(await rows('before@example.com')).toEqual([]);
    expect(await rows('after@example.com')).toEqual([{ userId: sub, userEmail: 'after@example.com' }]);
  });

  test('a new person with a reused email does not inherit bound roles', async () => {
    const sub = crypto.randomUUID();
    await bound('reused@example.com', sub);
    expect((await loadCaller(await sqlApp(), { email: 'reused@example.com', userId: crypto.randomUUID() })).assignments).toEqual([]);
    expect(await rows('reused@example.com')).toEqual([{ userId: sub, userEmail: 'reused@example.com' }]);
  });

  test('changing a grant to another email unbinds it from the old person', async () => {
    const sub = crypto.randomUUID();
    await bound('moved@example.com', sub);
    const [row] = (await admin.functions.listAccess.invoke({ input: { modelCode: m, entityCode: null } })).filter((x) => x.userEmail === 'moved@example.com');
    value(await admin.functions.updateAccess.invoke({ input: { ...g({ userEmail: 'moved2@example.com', role: 'readonly' }), id: row.id } }));
    expect(await rows('moved2@example.com')).toEqual([{ userId: null, userEmail: 'moved2@example.com' }]);
    expect((await loadCaller(await sqlApp(), { email: 'moved@example.com', userId: sub })).assignments).toEqual([]);
  });
});
