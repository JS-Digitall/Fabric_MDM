// Value parsing and validation against metadata. Never truncates or rounds: a value that
// doesn't fit is an error the caller sees.
import type { FieldError, MemberStatus } from '@rayfin-app/shared';
import type { FieldDef } from '../query.js';
import { toField, type EntityMeta } from './catalog.js';

export type Coerced = { ok: true; value: unknown } | { ok: false; error: FieldError };

const INT_MIN = -2147483648, INT_MAX = 2147483647;
const DECIMAL = /^(-?)(\d*)(?:\.(\d+))?$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

const err = (f: FieldDef, code: FieldError['code'], message: string): Coerced => ({ ok: false, error: { field: f.code, code, message } });

/** Parses `v` as a value of field `f`. `null`/`undefined` pass through as null (mandatory is checked elsewhere). */
export function coerce(f: FieldDef, v: unknown): Coerced {
  if (v === null || v === undefined) return { ok: true, value: null };
  switch (f.type) {
    case 'text':
    case 'status':
    case 'reference': {
      if (typeof v !== 'string') return err(f, 'type', 'Expected text');
      const max = f.type === 'reference' ? 100 : f.type === 'status' ? 20 : f.length ?? null;
      if (max !== null && v.length > max) return err(f, 'tooLong', `At most ${max} characters (got ${v.length})`);
      return { ok: true, value: v };
    }
    case 'int': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v.trim()) : NaN;
      if (!Number.isInteger(n)) return err(f, 'type', 'Expected a whole number');
      if (n < INT_MIN || n > INT_MAX) return err(f, 'range', `Must be between ${INT_MIN} and ${INT_MAX}`);
      return { ok: true, value: n };
    }
    case 'decimal': {
      const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : '';
      const m = DECIMAL.exec(s);
      if (!m || (m[2] === '' && m[3] === undefined)) return err(f, 'type', 'Expected a decimal number such as 1234.56');
      const p = f.precision ?? 18, sc = f.scale ?? 2;
      const intDigits = m[2].replace(/^0+/, '').length; // leading zeros, and a lone 0, take no precision
      const fracDigits = m[3]?.length ?? 0;
      if (intDigits > p - sc || fracDigits > sc) {
        return err(f, 'precision', `At most ${p - sc} digits before and ${sc} after the decimal point`);
      }
      return { ok: true, value: m[2] === '' ? `${m[1]}0${s.slice(m[1].length)}` : s };
    }
    case 'date': {
      if (typeof v !== 'string') return err(f, 'type', 'Expected a date (YYYY-MM-DD)');
      const d = DATE_ONLY.exec(v);
      if (d) {
        const dt = new Date(Date.UTC(+d[1], +d[2] - 1, +d[3]));
        const real = dt.getUTCFullYear() === +d[1] && dt.getUTCMonth() === +d[2] - 1 && dt.getUTCDate() === +d[3];
        return real ? { ok: true, value: v } : err(f, 'type', 'Not a valid date');
      }
      if (DATE_TIME.test(v) && !Number.isNaN(Date.parse(v))) {
        const datePart = DATE_ONLY.exec(v.slice(0, 10));
        if (datePart && new Date(Date.UTC(+datePart[1], +datePart[2] - 1, +datePart[3])).getUTCDate() === +datePart[3]) return { ok: true, value: v };
      }
      return err(f, 'type', 'Not a valid date');
    }
    case 'bool':
      // Defaults are stored as text, so 'true'/'false' are accepted too.
      if (v === 'true' || v === 'false') return { ok: true, value: v === 'true' };
      return typeof v === 'boolean' ? { ok: true, value: v } : err(f, 'type', 'Expected true or false');
    case 'uuid':
      return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
        ? { ok: true, value: v } : err(f, 'type', 'Expected an id');
    default:
      return err(f, 'invalid', 'Unknown type');
  }
}

const MEMBER_CODE = /^\S(?:[^\p{Cc}]{0,98}\S)?$/u;
/** 1-100 characters, no control characters, no whitespace at either end. */
export function memberCodeError(code: unknown): FieldError | null {
  return typeof code === 'string' && MEMBER_CODE.test(code) && !/\p{Cc}/u.test(code) ? null
    : { field: 'code', code: 'invalid', message: 'Up to 100 characters, without control characters or spaces at either end' };
}

/** Allowed lifecycle moves (B-06). Retired is final; there is no delete. */
export const TRANSITIONS: Record<MemberStatus, MemberStatus[]> = {
  draft: ['active', 'retired'],
  active: ['inactive', 'blocked', 'retired'],
  inactive: ['active', 'retired'],
  blocked: ['active', 'retired'],
  retired: [],
};

export type Validated = { ok: true; values: Record<string, unknown> } | { ok: false; errors: FieldError[] };

/**
 * Checks member attribute values against metadata and collects every error.
 * create: every attribute gets a value (given, else default, else null); missing mandatory = required.
 * update: only given attributes; an explicit null on a mandatory attribute = required.
 */
export function validateValues(entity: EntityMeta, values: Record<string, unknown>, mode: 'create' | 'update'): Validated {
  const errors: FieldError[] = [];
  const out: Record<string, unknown> = {};
  const byCode = new Map(entity.attributes.map((a) => [a.code, a]));
  const input = values && typeof values === 'object' ? values : {};
  for (const k of Object.keys(input)) {
    if (!byCode.has(k)) errors.push({ field: k, code: 'invalid', message: `${k} is not an attribute of ${entity.code}` });
  }
  for (const a of entity.attributes) {
    const given = Object.hasOwn(input, a.code);
    if (!given && mode === 'update') continue;
    const raw = given ? input[a.code] : a.defaultValue;
    const c = coerce(toField(a), raw === '' && a.dataType !== 'text' ? null : raw);
    if (!c.ok) { errors.push(c.error); continue; }
    if (c.value === null && a.mandatory) { errors.push({ field: a.code, code: 'required', message: `${a.name} is required` }); continue; }
    out[a.code] = c.value;
  }
  return errors.length ? { ok: false, errors } : { ok: true, values: out };
}
