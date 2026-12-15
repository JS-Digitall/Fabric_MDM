import { describe, expect, test } from 'vitest';
import type { AttributeDto } from '@rayfin-app/shared';
import { toField, type EntityMeta } from '../../functions/src/mdm/catalog.js';
import { coerce, memberCodeError, validateValues } from '../../functions/src/mdm/validate.js';
import { SYSTEM_FIELDS, type FieldDef } from '../../functions/src/query.js';

const f = (x: Partial<FieldDef>): FieldDef => ({ code: 'a', type: 'text', mandatory: false, ...x });
const errCode = (r: ReturnType<typeof coerce>) => (r.ok ? 'ok' : r.error.code);

describe('coerce', () => {
  test('4001 characters into a length-4000 text is tooLong, never truncated', () => {
    expect(errCode(coerce(f({ length: 4000 }), 'x'.repeat(4001)))).toBe('tooLong');
    expect(coerce(f({ length: 4000 }), 'x'.repeat(4000))).toEqual({ ok: true, value: 'x'.repeat(4000) });
  });
  test('decimal with more integer digits than precision-scale allows is a precision error', () => {
    expect(errCode(coerce(f({ type: 'decimal', precision: 18, scale: 2 }), '12345678901234567890.1'))).toBe('precision');
    expect(errCode(coerce(f({ type: 'decimal', precision: 18, scale: 2 }), '1.234'))).toBe('precision');
    expect(errCode(coerce(f({ type: 'decimal', precision: 18, scale: 2 }), '1e5'))).toBe('type');
  });
  test('int rejects text and out-of-range values', () => {
    expect(errCode(coerce(f({ type: 'int' }), 'abc'))).toBe('type');
    expect(errCode(coerce(f({ type: 'int' }), 2147483648))).toBe('range');
    expect(errCode(coerce(f({ type: 'int' }), 1.5))).toBe('type');
    expect(coerce(f({ type: 'int' }), '-42')).toEqual({ ok: true, value: -42 });
  });
  test('impossible dates are type errors', () => {
    expect(errCode(coerce(f({ type: 'date' }), '2026-13-40'))).toBe('type');
    expect(errCode(coerce(f({ type: 'date' }), '2026-02-30'))).toBe('type');
    expect(coerce(f({ type: 'date' }), '2026-02-28')).toEqual({ ok: true, value: '2026-02-28' });
    expect(coerce(f({ type: 'date' }), '2026-02-28T10:11:12.345Z').ok).toBe(true);
  });
  test('38-digit decimal passes and comes back as an identical string', () => {
    const v = '1234567890123456789012345678901234.5678';
    expect(coerce(f({ type: 'decimal', precision: 38, scale: 4 }), v)).toEqual({ ok: true, value: v });
  });
  test('bool accepts the strings "true"/"false" (how defaults are stored)', () => {
    expect(coerce(f({ type: 'bool' }), 'true')).toEqual({ ok: true, value: true });
    expect(coerce(f({ type: 'bool' }), 'false')).toEqual({ ok: true, value: false });
  });
  test('decimal with scale equal to precision accepts values below 1, with or without a leading 0', () => {
    const rate = f({ type: 'decimal', precision: 4, scale: 4 });
    expect(coerce(rate, '0.1234')).toEqual({ ok: true, value: '0.1234' });
    expect(coerce(rate, '.5')).toEqual({ ok: true, value: '0.5' });
    expect(errCode(coerce(rate, '1.0'))).toBe('precision');
    expect(errCode(coerce(rate, '.'))).toBe('type');
  });
  test('bool needs a boolean; reference needs a string code', () => {
    expect(errCode(coerce(f({ type: 'bool' }), 'yes'))).toBe('type');
    expect(errCode(coerce(f({ type: 'reference' }), 5))).toBe('type');
    expect(coerce(f({ type: 'reference' }), 'EMEA')).toEqual({ ok: true, value: 'EMEA' });
  });
});

describe('validateValues', () => {
  const attributes = [
    { code: 'region', name: 'Region', dataType: 'reference', mandatory: true, defaultValue: null, reference: { modelCode: 'crm', entityCode: 'Region' } },
    { code: 'segment', name: 'Segment', dataType: 'text', length: 20, mandatory: false, defaultValue: 'SMB', reference: null },
    { code: 'qty', name: 'Qty', dataType: 'int', mandatory: true, defaultValue: '1', reference: null },
    { code: 'founded', name: 'Founded', dataType: 'date', mandatory: false, defaultValue: null, reference: null },
  ].map((a, i) => ({ length: null, precision: null, scale: null, displayOrder: i, displayWidth: null, description: null, ...a })) as AttributeDto[];
  const meta = {
    id: '00000000-0000-0000-0000-000000000000', modelCode: 'crm', code: 'Customer', name: 'Customer', description: null,
    isReference: false, editMode: 'direct', scopeAttrs: [null, null, null], attributes,
    fields: [...SYSTEM_FIELDS, ...attributes.map(toField)],
  } as EntityMeta;

  test('defaults are applied on create', () => {
    expect(validateValues(meta, { region: 'EMEA' }, 'create')).toEqual({ ok: true, values: { region: 'EMEA', segment: 'SMB', qty: 1, founded: null } });
  });
  test('a missing mandatory value is required on create; explicit null is required on update', () => {
    expect(validateValues(meta, {}, 'create')).toEqual({ ok: false, errors: [expect.objectContaining({ field: 'region', code: 'required' })] });
    expect(validateValues(meta, { qty: null }, 'update')).toEqual({ ok: false, errors: [expect.objectContaining({ field: 'qty', code: 'required' })] });
    expect(validateValues(meta, { segment: 'X' }, 'update')).toEqual({ ok: true, values: { segment: 'X' } });
  });
  test('system fields and unknown fields are invalid as values', () => {
    const r = validateValues(meta, { region: 'EMEA', status: 'active', nope: 1 }, 'create');
    expect(r.ok ? [] : r.errors.map((e) => `${e.field}:${e.code}`)).toEqual(['status:invalid', 'nope:invalid']);
  });
  test('errors are collected for several bad fields at once', () => {
    const r = validateValues(meta, { region: 'EMEA', segment: 'x'.repeat(21), qty: 'abc', founded: '2026-13-40' }, 'create');
    expect(r.ok ? [] : r.errors.map((e) => `${e.field}:${e.code}`)).toEqual(['segment:tooLong', 'qty:type', 'founded:type']);
  });
});

describe('memberCodeError', () => {
  test.each(['-1', 'N/A', 'A B', 'Ä-01', 'x'.repeat(100)])('member code %s is allowed', (c) => expect(memberCodeError(c)).toBeNull());
  test.each(['', ' A', 'A ', 'A\tB', 'x'.repeat(101), 42, null])('member code %s is refused', (c) =>
    expect(memberCodeError(c)).toMatchObject({ field: 'code', code: 'invalid' }));
});
