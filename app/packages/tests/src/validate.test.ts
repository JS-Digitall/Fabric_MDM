import { describe, expect, test } from 'vitest';
import { coerce } from '../../functions/src/mdm/validate.js';
import type { FieldDef } from '../../functions/src/query.js';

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
  test('bool needs a boolean; reference needs a string code', () => {
    expect(errCode(coerce(f({ type: 'bool' }), 'yes'))).toBe('type');
    expect(errCode(coerce(f({ type: 'reference' }), 5))).toBe('type');
    expect(coerce(f({ type: 'reference' }), 'EMEA')).toEqual({ ok: true, value: 'EMEA' });
  });
});
