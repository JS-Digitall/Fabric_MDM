import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, MemberRow, MemberValue, Result, RuleDefinition } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let steward: TestClient;
let reader: TestClient;
let requestor: TestClient;
let approver: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), dataType: 'text', mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const key = (code: string, entityCode = 'Customer') => ({ modelCode: m, entityCode, code });
const create = (c: TestClient, code: string, values: Record<string, MemberValue>, name: string | null = 'Named', entityCode = 'Customer') =>
  c.functions.createMember.invoke({ input: { ...key(code, entityCode), name, values } });
const update = (c: TestClient, code: string, expectedVersion: number, values: Record<string, MemberValue>, name?: string | null) =>
  c.functions.updateMember.invoke({ input: { ...key(code), expectedVersion, values, ...(name !== undefined && { name }) } });
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
};
const ruleNames = (row: MemberRow) => row.validationIssues.map((i) => i.ruleName);
const rule = (entityCode: string, name: string, priority: number, definition: RuleDefinition, enabled = true) =>
  admin.functions.saveBusinessRule.invoke({ input: { modelCode: m, entityCode, name, priority, enabled, definition } });
const DE_NEEDS_VAT: RuleDefinition = { when: { field: 'country', op: 'eq', to: { value: 'de' } }, then: [{ kind: 'required', field: 'vat' }], else: [], severity: 'error' };

beforeAll(async () => {
  m = uniqueCode('rsv');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: 'CRM' } }));
  for (const e of ['Customer', 'Vendor']) value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference: false } }));
  for (const a of [{ code: 'first', length: 30 }, { code: 'last', length: 30 }, { code: 'full', length: 20 }, { code: 'country', length: 10 }, { code: 'vat', length: 20 }]) {
    value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Customer', attribute: attr(a) } }));
  }
  for (const a of [{ code: 'country', length: 10 }, { code: 'vat', length: 20 }, { code: 'full', length: 40 }]) {
    value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Vendor', attribute: attr(a) } }));
  }
  for (const r of [
    await rule('Customer', 'Default country', 1, { when: null, then: [{ kind: 'default', field: 'country', to: { value: 'DE' } }], else: [], severity: 'warning' }),
    await rule('Customer', 'Full name', 2, {
      when: { field: 'first', op: 'notBlank' }, then: [{ kind: 'derive', field: 'full', parts: [{ field: 'first' }, { value: ' ' }, { field: 'last' }] }], else: [], severity: 'error',
    }),
    await rule('Customer', 'First needed', 3, { when: null, then: [{ kind: 'required', field: 'first' }], else: [], severity: 'error' }, false),
    await rule('Customer', 'DE needs VAT', 5, DE_NEEDS_VAT),
    await rule('Customer', 'VAT for FR', 6, { when: { field: 'country', op: 'eq', to: { value: 'FR' } }, then: [{ kind: 'required', field: 'vat' }], else: [], severity: 'warning' }),
    await rule('Customer', 'Name required', 10, { when: null, then: [{ kind: 'required', field: 'name' }], else: [], severity: 'warning' }),
    await rule('Vendor', 'DE needs VAT', 5, DE_NEEDS_VAT),
    await rule('Vendor', 'Label', 2, {
      when: { field: 'vat', op: 'notBlank' }, then: [{ kind: 'derive', field: 'full', parts: [{ field: 'country' }, { value: '-' }, { field: 'vat' }] }], else: [], severity: 'error',
    }),
    await rule('Vendor', 'Name required', 10, { when: null, then: [{ kind: 'required', field: 'name' }], else: [], severity: 'warning' }),
  ]) value(r);
  value(await admin.functions.setEditMode.invoke({ input: { modelCode: m, entityCode: 'Vendor', editMode: 'approval' } }));
  await grant('steward@example.com', 'steward', { model: m });
  await grant('reader@example.com', 'readonly', { model: m });
  await grant('requestor@example.com', 'requestor', { model: m });
  await grant('approver@example.com', 'approver', { model: m });
  for (const role of ['steward', 'readonly'] as const) {
    value(await admin.functions.setFieldAccess.invoke({ input: { modelCode: m, entityCode: 'Customer', attributeCode: 'vat', role, access: 'none' } }));
  }
  steward = await signInAs('steward@example.com');
  reader = await signInAs('reader@example.com');
  requestor = await signInAs('requestor@example.com');
  approver = await signInAs('approver@example.com');
});

describe('create and update', () => {
  test('a warning saves and is stored; the returned and the read member carry it', async () => {
    const saved = value(await create(admin, 'W1', { country: 'AT' }, null));
    expect([saved.validationStatus, ruleNames(saved)]).toEqual(['warnings', ['Name required']]);
    expect(saved.validationIssues[0]).toMatchObject({ field: 'name', template: '{field} is required', params: { field: 'name', rule: 'Name required' } });
    const read = (await admin.functions.getMember.invoke({ input: key('W1') }))!;
    expect([read.validationStatus, ruleNames(read)]).toEqual(['warnings', ['Name required']]);
  });

  test('an error rule refuses the save; once it holds the member is valid with its derived value', async () => {
    const refused = await create(admin, 'D1', { first: 'Ada', last: 'Lovelace', country: 'DE' });
    expect(errorsOf(refused)).toEqual(['vat:rule']);
    expect(!refused.ok && refused.errors[0]).toMatchObject({ template: '{field} is required', params: { field: 'vat', rule: 'DE needs VAT' } });
    const saved = value(await create(admin, 'D1', { first: 'Ada', last: 'Lovelace', country: 'DE', vat: 'DE1' }));
    expect([saved.validationStatus, saved.validationIssues, saved.values.full]).toEqual(['valid', [], 'Ada Lovelace']);
  });

  test('a default fills an empty field, and later rules see it', async () => {
    expect(errorsOf(await create(admin, 'D2', { first: 'A' }))).toEqual(['vat:rule']);
    const saved = value(await create(admin, 'D2', { first: 'A', vat: 'V2' }));
    expect(saved.values.country).toBe('DE');
  });

  test('an update clearing a field with a default gets the default back', async () => {
    const v1 = value(await create(admin, 'U1', { country: 'AT', vat: 'V' }));
    const v2 = value(await update(admin, 'U1', v1.version, { country: null }));
    expect(v2.values.country).toBe('DE');
  });

  test('an update fixing the warning makes the member valid', async () => {
    const before = (await admin.functions.getMember.invoke({ input: key('W1') }))!;
    const fixed = value(await update(admin, 'W1', before.version, {}, 'Now named'));
    expect([fixed.validationStatus, fixed.validationIssues]).toEqual(['valid', []]);
  });

  test('a derived value that does not fit refuses the save, naming the rule', async () => {
    const r = await create(admin, 'O1', { first: 'Bartholomew', last: 'Featherstonehaugh', country: 'AT' });
    expect(errorsOf(r)).toEqual(['full:rule']);
    expect(!r.ok && r.errors[0].params).toMatchObject({ rule: 'Full name' });
    expect(await admin.functions.getMember.invoke({ input: key('O1') })).toBeNull();
  });

  test('a disabled rule never fires', async () => {
    const saved = value(await create(admin, 'X1', { country: 'AT' }));
    expect([saved.validationStatus, saved.validationIssues]).toEqual(['valid', []]);
  });
});

describe('status-only changes and stored breaches', () => {
  test('a member breaking an error rule can change status, keeps its stored status, and other edits are refused', async () => {
    await (await sqlAdmin()).request().query(`INSERT INTO [${m}].[Customer] (code, name, status, country) VALUES ('S1', 'Old', 'active', 'DE')`);
    const r = value(await admin.functions.setMemberStatus.invoke({ input: { ...key('S1'), expectedVersion: 1, status: 'inactive' } }));
    expect([r.status, r.validationStatus]).toEqual(['inactive', 'notValidated']);
    const refused = await update(admin, 'S1', r.version, {}, 'New');
    expect(errorsOf(refused)).toEqual(['vat:rule']);
    expect(!refused.ok && refused.errors[0].params).toMatchObject({ rule: 'DE needs VAT' });
  });
});

describe('batch paths: one row breaking the error rule, the others save', () => {
  test('grid Save all (updateMembers)', async () => {
    const versions: number[] = [];
    for (const code of ['G1', 'G2', 'G3']) versions.push(value(await create(admin, code, { country: 'AT' })).version);
    const r = value(await admin.functions.updateMembers.invoke({ input: { modelCode: m, entityCode: 'Customer', channel: 'grid', rows: [
      { code: 'G1', expectedVersion: versions[0], values: { vat: 'A1' } },
      { code: 'G2', expectedVersion: versions[1], values: { country: 'DE' } },
      { code: 'G3', expectedVersion: versions[2], values: { vat: 'A3' } },
    ] } }));
    expect(r.map((x) => (x.ok ? 'ok' : x.errors.map((e) => `${e.field}:${e.code}`).join()))).toEqual(['ok', 'vat:rule', 'ok']);
  });

  test('importMembers', async () => {
    const r = value(await admin.functions.importMembers.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [
      { code: 'I1', name: 'One', values: { country: 'AT' }, expectedVersion: null },
      { code: 'I2', name: 'Two', values: { country: 'DE' }, expectedVersion: null },
      { code: 'I3', name: 'Three', values: { country: 'AT' }, expectedVersion: null },
    ] } }));
    expect(r.rows.map((x) => (x.ok ? x.action : x.errors.map((e) => `${e.field}:${e.code}`).join()))).toEqual(['created', 'vat:rule', 'created']);
  });

  test('previewImport shows warnings per row and error rules as row errors', async () => {
    const r = value(await admin.functions.previewImport.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [
      { code: 'P1', values: { country: 'AT' } },
      { code: 'P2', name: 'Two', values: { country: 'DE' } },
    ] } }));
    expect(r[0]).toMatchObject({ action: 'create' });
    expect(r[0].action !== 'error' && r[0].warnings?.map((w) => w.ruleName)).toEqual(['Name required']);
    expect(r[1].action === 'error' && r[1].errors.map((e) => `${e.field}:${e.code}`)).toEqual(['vat:rule']);
  });

  test('a re-imported row whose stored value was derived is unchanged, even with a stale derived cell', async () => {
    const saved = value(await create(admin, 'R1', { first: 'Grace', last: 'Hopper', country: 'AT' }));
    const row = { code: 'R1', name: 'Named', values: { first: 'Grace', last: 'Hopper', full: 'Grace Hopper', country: 'AT' } };
    const stale = { ...row, values: { ...row.values, full: 'Somebody else' } };
    const r = value(await admin.functions.previewImport.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [row, stale] } }));
    expect(r.map((x) => x.action)).toEqual(['unchanged', 'unchanged']);
    value(await admin.functions.importMembers.invoke({ input: { modelCode: m, entityCode: 'Customer', rows: [{ ...stale, expectedVersion: saved.version }] } }));
    expect((await admin.functions.getMember.invoke({ input: key('R1') }))!.version).toBe(saved.version);
  });
});

describe('change requests and rollback', () => {
  test('submit breaking the error rule is refused; approve re-runs the rules on the current row', async () => {
    const submit = (input: Record<string, unknown>) => requestor.functions.submitChangeRequest.invoke({ input: { modelCode: m, entityCode: 'Vendor', ...input } as never });
    expect(errorsOf(await submit({ kind: 'create', code: 'V1', values: { country: 'DE' } }))).toEqual(['vat:rule']);
    const created = value(await submit({ kind: 'create', code: 'V2', values: { country: 'AT' } }));
    value(await approver.functions.decideChangeRequest.invoke({ input: { id: created.id, expectedRevision: created.revision, decision: 'approve' } }));
    const edit = value(await submit({ kind: 'update', code: 'V2', baseVersion: 1, name: 'Renamed' }));
    // The live row breaks the rule without a new version (fixture): approve must not trust the submit-time check.
    await (await sqlAdmin()).request().query(`UPDATE [${m}].[Vendor] SET country = 'DE' WHERE code = 'V2'`);
    const decided = await approver.functions.decideChangeRequest.invoke({ input: { id: edit.id, expectedRevision: edit.revision, decision: 'approve' } });
    expect(errorsOf(decided)).toEqual(['vat:rule']);
  });

  test('rollback to a version that breaks the error rule is refused naming the rule', async () => {
    const v1 = value(await create(admin, 'RB1', { country: 'AT' }, 'n1'));
    const v2 = value(await update(admin, 'RB1', v1.version, {}, 'n2'));
    await (await sqlAdmin()).request().query(`UPDATE mdm.MemberHistory SET [values] = JSON_MODIFY([values], '$.country', 'DE')
      WHERE modelCode = '${m}' AND entityCode = 'Customer' AND memberCode = 'RB1' AND version = 1`);
    const r = await admin.functions.rollbackMember.invoke({ input: { ...key('RB1'), toVersion: 1, expectedVersion: v2.version } });
    expect(errorsOf(r)).toEqual(['vat:rule']);
    expect(!r.ok && r.errors[0].params).toMatchObject({ rule: 'DE needs VAT' });
  });
});

describe('import on an approval entity', () => {
  const vendorRows = (c: TestClient, rows: never[]) => c.functions.previewImport.invoke({ input: { modelCode: m, entityCode: 'Vendor', rows } });

  test('preview shows the warning of a row missing the warned field', async () => {
    const r = value(await vendorRows(requestor, [{ code: 'VP1', values: { country: 'AT' } }] as never[]));
    expect(r[0].action !== 'error' && [r[0].action, r[0].warnings?.map((w) => w.ruleName)]).toEqual(['create', ['Name required']]);
  });

  test('a re-imported row whose stored value was derived previews unchanged and commits no change request', async () => {
    const req = value(await requestor.functions.submitChangeRequest.invoke({ input: { modelCode: m, entityCode: 'Vendor', kind: 'create', code: 'VU1', name: 'N', values: { country: 'AT', vat: 'V9' } } as never }));
    value(await approver.functions.decideChangeRequest.invoke({ input: { id: req.id, expectedRevision: req.revision, decision: 'approve' } }));
    expect((await requestor.functions.getMember.invoke({ input: key('VU1', 'Vendor') }))!.values.full).toBe('AT-V9');
    const row = { code: 'VU1', name: 'N', values: { country: 'AT', vat: 'V9', full: 'AT-V9' } };
    const stale = { ...row, values: { ...row.values, full: 'stale' } };
    expect(value(await vendorRows(requestor, [row, stale] as never[])).map((x) => x.action)).toEqual(['unchanged', 'unchanged']);
    const r = value(await requestor.functions.importMembers.invoke({ input: { modelCode: m, entityCode: 'Vendor', rows: [{ ...stale, expectedVersion: 1 }] } }));
    expect(r.rows).toEqual([{ code: 'VU1', ok: true, action: 'updated' }]);
    const open = await (await sqlAdmin()).request().query(`SELECT COUNT(*) AS n FROM mdm.ChangeRequest WHERE modelCode = '${m}' AND memberCode = 'VU1' AND state = 'pending'`);
    expect(open.recordset[0].n).toBe(0);
  });
});

describe('masking', () => {
  test('a reader without read access to the field sees the issue without field or rule', async () => {
    value(await create(admin, 'M1', { country: 'FR' }));
    expect(ruleNames((await admin.functions.getMember.invoke({ input: key('M1') }))!)).toEqual(['VAT for FR']);
    const seen = (await reader.functions.getMember.invoke({ input: key('M1') }))!;
    expect(seen.validationIssues).toEqual([{ ruleId: null, ruleName: null, field: null, template: "An issue on a field you can't see", params: {} }]);
  });

  test('a writer without read access to the field gets a masked refusal', async () => {
    const r = await create(steward, 'M2', { country: 'DE' });
    expect(!r.ok && r.errors).toEqual([expect.objectContaining({ field: null, code: 'rule', message: "A rule refused this change on a field you can't see", params: {} })]);
  });

  test('a derived hidden reference that does not exist is refused without revealing the value', async () => {
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Account', name: 'Account', isReference: true } }));
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Lead', name: 'Lead', isReference: false } }));
    for (const a of [{ code: 'src', length: 30 }, { code: 'note', length: 30 }, { code: 'acct', dataType: 'reference', length: null, reference: { modelCode: m, entityCode: 'Account' } }]) {
      value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Lead', attribute: attr(a) } }));
    }
    for (const attributeCode of ['src', 'acct']) {
      value(await admin.functions.setFieldAccess.invoke({ input: { modelCode: m, entityCode: 'Lead', attributeCode, role: 'steward', access: 'none' } }));
    }
    value(await rule('Lead', 'Account from source', 1, { when: { field: 'src', op: 'notBlank' }, then: [{ kind: 'derive', field: 'acct', parts: [{ field: 'src' }] }], else: [], severity: 'error' }));
    const saved = value(await create(admin, 'L1', { note: 'n' }, 'Named', 'Lead'));
    await (await sqlAdmin()).request().query(`UPDATE ${m}.Lead SET src = 'SECRET42' WHERE code = 'L1'`);
    const r = await steward.functions.updateMember.invoke({ input: { ...key('L1', 'Lead'), expectedVersion: saved.version, values: { note: 'changed' } } });
    expect(!r.ok && r.errors).toEqual([expect.objectContaining({ field: null, code: 'rule', message: "A rule refused this change on a field you can't see", params: {} })]);
    expect(JSON.stringify(r)).not.toMatch(/SECRET42|Account/);
  });

  test('a typed reference a rule overwrites from a hidden field is masked; a typed one kept is not', async () => {
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Acct2', name: 'Acct2', isReference: true } }));
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Lead2', name: 'Lead2', isReference: false } }));
    for (const a of [{ code: 'src', length: 30 }, { code: 'acct', dataType: 'reference', length: null, reference: { modelCode: m, entityCode: 'Acct2' } }]) {
      value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Lead2', attribute: attr(a) } }));
    }
    value(await admin.functions.setFieldAccess.invoke({ input: { modelCode: m, entityCode: 'Lead2', attributeCode: 'src', role: 'steward', access: 'none' } }));
    value(await rule('Lead2', 'Acct from source', 1, { when: { field: 'src', op: 'notBlank' }, then: [{ kind: 'derive', field: 'acct', parts: [{ field: 'src' }] }], else: [], severity: 'error' }));
    const saved = value(await create(admin, 'L1', {}, 'Named', 'Lead2'));
    const typed = await steward.functions.updateMember.invoke({ input: { ...key('L1', 'Lead2'), expectedVersion: saved.version, values: { acct: 'TYPO9' } } });
    expect(!typed.ok && typed.errors).toEqual([expect.objectContaining({ field: 'acct', code: 'reference' })]);
    await (await sqlAdmin()).request().query(`UPDATE ${m}.Lead2 SET src = 'SECRET42' WHERE code = 'L1'`);
    const r = await steward.functions.updateMember.invoke({ input: { ...key('L1', 'Lead2'), expectedVersion: saved.version, values: { acct: 'TYPO9' } } });
    expect(!r.ok && r.errors).toEqual([expect.objectContaining({ field: null, code: 'rule', message: "A rule refused this change on a field you can't see", params: {} })]);
    expect(JSON.stringify(r)).not.toMatch(/SECRET42/);
  });
});

test('queryMembers filters on validationStatus', async () => {
  const r = await admin.functions.queryMembers.invoke({ input: {
    modelCode: m, entityCode: 'Customer', filters: [{ field: 'validationStatus', op: 'eq', value: 'warnings' }], orderBy: [], pageSize: 100,
  } });
  expect(r.rows.length).toBeGreaterThan(0);
  expect(r.rows.every((x) => x.validationStatus === 'warnings')).toBe(true);
  expect(r.rows.map((x) => x.code)).toContain('M1');
});
