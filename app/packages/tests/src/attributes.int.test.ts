import { beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, MemberValue, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';

// Release 1.3: retire, restore and correct attributes through updateAttribute.
let admin: TestClient;
let steward: TestClient;

const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;
const errorsOf = <T>(r: Result<T>) => (r.ok ? [] : r.errors.map((e: FieldError) => `${e.field}:${e.code}`));
const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(errorsOf(r).join());
  return r.value;
};

/** A fresh model with entity Customer (and reference entity Region with member R1); returns helpers bound to it. */
async function fixture(attrs: Record<string, unknown>[], opts: { approval?: boolean } = {}) {
  const m = uniqueCode('at');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: m } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Region', name: 'Region', isReference: true } }));
  value(await admin.functions.createMember.invoke({ input: { modelCode: m, entityCode: 'Region', code: 'R1', values: {} } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Customer', name: 'Customer', isReference: false } }));
  const ref = { modelCode: m, entityCode: 'Customer' };
  for (const a of attrs) {
    const reference = a.dataType === 'reference' ? { modelCode: m, entityCode: 'Region' } : null;
    value(await admin.functions.addAttribute.invoke({ input: { ...ref, attribute: attr({ reference, ...a }) } }));
  }
  if (opts.approval) value(await admin.functions.setEditMode.invoke({ input: { ...ref, editMode: 'approval' } }));
  return {
    m, ref,
    update: (input: Record<string, unknown>, c = admin) => c.functions.updateAttribute.invoke({ input: { ...ref, ...input } as never }),
    entity: async () => (await admin.functions.getCatalog.invoke({ input: {} })).models.find((x) => x.code === m)!.entities.find((e) => e.code === 'Customer')!,
    create: (code: string, values: Record<string, MemberValue>) => admin.functions.createMember.invoke({ input: { ...ref, code, values } }),
    edit: (code: string, expectedVersion: number, values: Record<string, MemberValue>) =>
      admin.functions.updateMember.invoke({ input: { ...ref, code, expectedVersion, values } }),
    get: (code: string) => admin.functions.getMember.invoke({ input: { ...ref, code } }),
    history: (code: string) => admin.functions.getMemberHistory.invoke({ input: { ...ref, code } }),
    addAttribute: (a: Record<string, unknown>) => admin.functions.addAttribute.invoke({ input: { ...ref, attribute: attr(a) } }),
  };
}

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  steward = await signInAs('steward@example.com');
});

describe('retire and restore', () => {
  test('retire hides the attribute everywhere and keeps the data; restore brings it back', async () => {
    const f = await fixture([{ code: 'segment', dataType: 'text', length: 10, mandatory: true, defaultValue: 'A' }, { code: 'note', dataType: 'text', length: 20 }]);
    value(await f.create('C1', { segment: 'B' }));
    expect(errorsOf(await f.update({ code: 'segment', retired: true }))).toEqual([]);
    const e = await f.entity();
    expect(e.attributes.map((a) => a.code)).toEqual(['note']);
    expect((e as { retired?: unknown }).retired).toEqual([{ code: 'segment', name: 'segment' }]);
    expect((await f.get('C1'))!.values).not.toHaveProperty('segment');
    expect((await f.history('C1'))[0].values).not.toHaveProperty('segment');
    expect(errorsOf(await f.create('C2', { segment: 'B' }))).toEqual(['segment:invalid']);
    expect(errorsOf(await f.create('C3', {}))).toEqual([]);
    expect(errorsOf(await f.addAttribute({ code: 'segment', dataType: 'int' }))).toEqual(['code:duplicate']);

    expect(errorsOf(await f.update({ code: 'segment', retired: false }))).toEqual([]);
    expect((await f.get('C1'))!.values.segment).toBe('B');
    expect((await f.entity()).attributes.find((a) => a.code === 'segment')!.mandatory).toBe(false);
    expect((await f.entity() as { retired?: unknown[] }).retired ?? []).toEqual([]);
  });

  test('retiring a mandatory reference attribute lets members be created without it', async () => {
    const f = await fixture([{ code: 'region', dataType: 'reference', mandatory: true, defaultValue: 'R1' }]);
    value(await f.create('C1', {}));
    expect(errorsOf(await f.update({ code: 'region', retired: true }))).toEqual([]);
    expect(errorsOf(await f.create('C2', {}))).toEqual([]);
    expect(errorsOf(await f.update({ code: 'region', retired: false }))).toEqual([]);
    expect((await f.get('C1'))!.values.region).toBe('R1');
    expect((await f.get('C2'))!.values.region).toBeNull();
  });

  test('rollback to a version that had a retired attribute succeeds and ignores it', async () => {
    const f = await fixture([{ code: 'segment', dataType: 'text', length: 10 }, { code: 'note', dataType: 'text', length: 20 }]);
    value(await f.create('C1', { segment: 'A', note: 'x' }));
    value(await f.edit('C1', 1, { segment: 'B', note: 'y' }));
    value(await f.update({ code: 'segment', retired: true }));
    expect(errorsOf(await admin.functions.rollbackMember.invoke({ input: { ...f.ref, code: 'C1', toVersion: 1, expectedVersion: 2 } }))).toEqual([]);
    expect((await f.get('C1'))!.values).toEqual({ note: 'x' });
  });

  test('retire is refused for a scope dimension, a duplicate-rule field and with open change requests', async () => {
    const f = await fixture([{ code: 'region', dataType: 'reference' }, { code: 'city', dataType: 'text', length: 50 }]);
    value(await admin.functions.setScopeAttrs.invoke({ input: { ...f.ref, scopeAttrs: ['region', null, null] } }));
    expect(errorsOf(await f.update({ code: 'region', retired: true }))).toEqual(['retired:invalid']);
    value(await admin.functions.saveDuplicateRule.invoke({ input: { ...f.ref, name: 'City', fields: [{ field: 'city', method: 'exact' }] } }));
    expect(errorsOf(await f.update({ code: 'city', retired: true }))).toEqual(['retired:invalid']);

    const g = await fixture([{ code: 'note', dataType: 'text', length: 20 }], { approval: true });
    value(await admin.functions.submitChangeRequest.invoke({ input: { ...g.ref, code: 'N1', kind: 'create', values: { note: 'x' } } }));
    expect(errorsOf(await g.update({ code: 'note', retired: true }))).toEqual(['retired:invalid']);
  });

  test('a steward cannot retire; a retired attribute accepts no other change', async () => {
    const f = await fixture([{ code: 'note', dataType: 'text', length: 20 }]);
    await grant('steward@example.com', 'steward', { model: f.m });
    await expect(f.update({ code: 'note', retired: true }, steward)).rejects.toThrow(/forbidden/i);
    expect(errorsOf(await f.update({ code: 'note', retired: true, name: 'Other' }))).toEqual(['retired:invalid']);
    value(await f.update({ code: 'note', retired: true }));
    expect(errorsOf(await f.update({ code: 'note', name: 'Other' }))).toEqual(['retired:invalid']);
  });

  test('retire and restore are in the security log', async () => {
    const f = await fixture([{ code: 'note', dataType: 'text', length: 20 }]);
    value(await f.update({ code: 'note', retired: true }));
    const log = await admin.functions.getSecurityLog.invoke({ input: { modelCode: f.m } as never });
    const entries = (Array.isArray(log) ? log : (log as { entries: unknown[] }).entries) as { action: string; after: unknown }[];
    expect(entries.find((x) => x.action === 'attribute')).toMatchObject({ after: { attributeCode: 'note', retired: true } });
  });
});

describe('mandatory, size and default', () => {
  const retire = (f: Awaited<ReturnType<typeof fixture>>, code: string) =>
    admin.functions.setMemberStatus.invoke({ input: { ...f.ref, code, expectedVersion: 1, status: 'retired' } });

  test('a length that is not a number is refused, not taken as unlimited', async () => {
    const f = await fixture([{ code: 'segment', dataType: 'text', length: 10 }]);
    expect(errorsOf(await f.update({ code: 'segment', length: '2O' as never }))).toEqual(['length:range']);
  });

  test('mandatory is refused while a live member lacks a value, allowed when only retired ones do', async () => {
    const f = await fixture([{ code: 'segment', dataType: 'text', length: 10 }]);
    value(await f.create('C1', {}));
    expect(errorsOf(await f.update({ code: 'segment', mandatory: true }))).toEqual(['mandatory:required']);
    value(await retire(f, 'C1'));
    expect(errorsOf(await f.update({ code: 'segment', mandatory: true }))).toEqual([]);
    expect(errorsOf(await f.create('C2', {}))).toEqual(['segment:required']);
    expect(errorsOf(await f.update({ code: 'segment', mandatory: false }))).toEqual([]);
    expect(errorsOf(await f.create('C2', {}))).toEqual([]);
  });

  test('making an attribute optional works for a column created as mandatory', async () => {
    const f = await fixture([{ code: 'segment', dataType: 'text', length: 10, mandatory: true, defaultValue: 'A' }]);
    value(await f.create('C1', {}));
    expect(errorsOf(await f.update({ code: 'segment', mandatory: false }))).toEqual([]);
    expect(errorsOf(await f.create('C2', { segment: null }))).toEqual([]);
    expect((await f.get('C2'))!.values.segment).toBeNull();
  });

  test('making a reference optional keeps its link check', async () => {
    const f = await fixture([{ code: 'region', dataType: 'reference', mandatory: true, defaultValue: 'R1' }]);
    expect(errorsOf(await f.update({ code: 'region', mandatory: false }))).toEqual([]);
    expect(errorsOf(await f.create('C1', { region: null }))).toEqual([]);
    expect(errorsOf(await f.create('C2', { region: 'NOPE' }))).toEqual(['region:reference']);
  });

  test('length and precision only grow', async () => {
    const f = await fixture([{ code: 'note', dataType: 'text', length: 5 }, { code: 'amount', dataType: 'decimal', precision: 10, scale: 2 }]);
    expect(errorsOf(await f.update({ code: 'note', length: 20 }))).toEqual([]);
    expect(errorsOf(await f.create('C1', { note: 'x'.repeat(20) }))).toEqual([]);
    expect(errorsOf(await f.update({ code: 'note', length: 10 }))).toEqual(['length:range']);
    expect(errorsOf(await f.update({ code: 'note', length: null }))).toEqual([]);
    expect(errorsOf(await f.create('C2', { note: 'x'.repeat(5000) }))).toEqual([]);
    expect(errorsOf(await f.update({ code: 'note', length: 100 }))).toEqual(['length:range']);
    expect(errorsOf(await f.update({ code: 'amount', precision: 14, scale: 4 }))).toEqual([]);
    expect(errorsOf(await f.create('C3', { amount: '1234567890.1234' }))).toEqual([]);
    expect(errorsOf(await f.update({ code: 'amount', precision: 14, scale: 6 }))).toEqual(['precision:range']);
    expect(errorsOf(await f.update({ code: 'amount', scale: 3 }))).toEqual(['scale:range']);
    expect(errorsOf(await f.update({ code: 'amount', precision: 39, scale: 4 }))).toEqual(['precision:range']);
    expect(errorsOf(await f.update({ code: 'amount', length: 5 }))).toEqual(['length:invalid']);
    const e = await f.entity();
    expect(e.attributes.find((a) => a.code === 'note')!.length).toBeNull();
    expect(e.attributes.find((a) => a.code === 'amount')).toMatchObject({ precision: 14, scale: 4 });
  });

  test('widening a mandatory text column keeps it mandatory', async () => {
    const f = await fixture([{ code: 'segment', dataType: 'text', length: 5, mandatory: true, defaultValue: 'A' }]);
    expect(errorsOf(await f.update({ code: 'segment', length: 50 }))).toEqual([]);
    expect(errorsOf(await f.create('C1', { segment: null }))).toEqual(['segment:required']);
    expect(errorsOf(await f.create('C2', { segment: 'y'.repeat(50) }))).toEqual([]);
  });

  test('default is validated and applies to new members only', async () => {
    const f = await fixture([{ code: 'amount', dataType: 'decimal', precision: 10, scale: 2 }, { code: 'region', dataType: 'reference' }]);
    value(await f.create('C1', {}));
    expect(errorsOf(await f.update({ code: 'amount', defaultValue: 'abc' }))).toEqual(['defaultValue:type']);
    expect(errorsOf(await f.update({ code: 'amount', defaultValue: '1.50' }))).toEqual([]);
    expect((await f.get('C1'))!.values.amount).toBeNull();
    value(await f.create('C2', {}));
    expect((await f.get('C2'))!.values.amount).toBe('1.50');
    expect(errorsOf(await f.update({ code: 'amount', defaultValue: null }))).toEqual([]);
    value(await f.create('C3', {}));
    expect((await f.get('C3'))!.values.amount).toBeNull();
    expect(errorsOf(await f.update({ code: 'region', defaultValue: 'NOPE' }))).toEqual(['defaultValue:reference']);
    expect(errorsOf(await f.update({ code: 'region', defaultValue: 'R1' }))).toEqual([]);
  });

  test('mandatory, size and default changes are in the security log', async () => {
    const f = await fixture([{ code: 'note', dataType: 'text', length: 5 }]);
    value(await f.update({ code: 'note', length: 10, defaultValue: 'x' }));
    const log = await admin.functions.getSecurityLog.invoke({ input: { modelCode: f.m } });
    expect(log.entries.find((x) => x.action === 'attribute')).toMatchObject({
      before: { attributeCode: 'note', length: 5, defaultValue: null }, after: { attributeCode: 'note', length: 10, defaultValue: 'x' },
    });
  });
});
