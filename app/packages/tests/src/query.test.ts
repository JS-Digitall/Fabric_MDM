import { describe, expect, test } from 'vitest';
import sql from 'mssql';
import {
  buildSelect, columnType, RESERVED_ATTRIBUTE_CODES, RESERVED_SCHEMAS, schemaIdent, SYSTEM_FIELDS, type FieldDef,
} from '../../functions/src/query.js';
import { RESERVED_ATTRIBUTE_CODES as SHARED_RESERVED, RESERVED_SCHEMAS as SHARED_RESERVED_SCHEMAS } from '@rayfin-app/shared';
import type { MemberQuery } from '@rayfin-app/shared';

type Req = Omit<MemberQuery, 'modelCode' | 'entityCode'>;

const attrs: FieldDef[] = [
  ...Array.from({ length: 20 }, (_, i) => ({ code: `txt${String(i + 1).padStart(2, '0')}`, type: 'text' as const, length: 200, mandatory: false })),
  ...Array.from({ length: 10 }, (_, i) => ({ code: `num${String(i + 1).padStart(2, '0')}`, type: 'decimal' as const, precision: 18, scale: 2, mandatory: false })),
  ...Array.from({ length: 5 }, (_, i) => ({ code: `int${i + 1}`, type: 'int' as const, mandatory: false })),
  ...Array.from({ length: 3 }, (_, i) => ({ code: `dt${i + 1}`, type: 'date' as const, mandatory: false })),
  ...Array.from({ length: 2 }, (_, i) => ({ code: `bool${i + 1}`, type: 'bool' as const, mandatory: false })),
];
const readable = [...SYSTEM_FIELDS, ...attrs];
const base: Req = { filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 50 };
const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('buildSelect (pure)', () => {
  test('rejects unknown field', () => {
    expect(() => buildSelect('s2b', 'Customer', readable, { ...base, filters: [{ field: 'nope', op: 'eq', value: 1 }] }, [{}])).toThrow(/field/i);
  });
  test('rejects non-readable field', () => {
    const few = SYSTEM_FIELDS.filter((f) => f.code === 'id' || f.code === 'code');
    expect(() => buildSelect('s2b', 'Customer', few, { ...base, orderBy: [{ field: 'txt01', dir: 'asc' }] }, [{}])).toThrow(/field/i);
  });
  test('rejects hostile identifiers', () => {
    expect(() => buildSelect('s2b', 'a]; drop table x;--', readable, base, [{}])).toThrow(/identifier/i);
  });
  test('caps pageSize at 500', () => {
    expect(buildSelect('s2b', 'Customer', readable, { ...base, pageSize: 10_000 }, [{}]).params.top.value).toBe(500);
  });
  test('no scope groups means no rows', () => {
    expect(buildSelect('s2b', 'Customer', readable, base, []).text).toContain('1 = 0');
  });
  test('scope groups become parameterized predicates', () => {
    const q = buildSelect('s2b', 'Customer', readable, base, [{ scope1: 'EMEA' }, { scope1: 'APAC' }]);
    expect(q.text).toMatch(/\[scope1\] = @/);
    expect(Object.values(q.params).map((p) => p.value)).toEqual(expect.arrayContaining(['EMEA', 'APAC']));
  });
  test('values never appear in SQL text', () => {
    const q = buildSelect('s2b', 'Customer', readable,
      { ...base, filters: [{ field: 'txt01', op: 'contains', value: "x'; drop table y;--" }, { field: 'status', op: 'in', value: ['active', 'draft'] }] }, [{}]);
    expect(q.text).not.toContain('drop table');
    expect(q.text).not.toContain("'active'");
  });
  test('reserved schemas are refused as model codes', () => {
    for (const m of ['mdm', 'DBO', 'sys', 'guest', 'INFORMATION_SCHEMA']) {
      expect(() => buildSelect(m, 'RoleAssignment', readable, base, [{}])).toThrow(/reserved/i);
    }
  });
  test('op name from the prototype is rejected', () => {
    expect(() => buildSelect('s2b', 'Customer', readable,
      { ...base, filters: [{ field: 'txt01', op: 'toString' as 'eq', value: 1 }] }, [{}])).toThrow(/operator/i);
  });
  test('malformed cursor gives a clean error', () => {
    for (const after of ['not-base64-json', b64('[{"a":1}]'), b64('["x"]'), b64('{"0":"x","1":"y"}')]) {
      expect(() => buildSelect('s2b', 'Customer', readable, { ...base, after }, [{}])).toThrow(/invalid cursor/i);
    }
  });
  test('in list over 500 values is refused', () => {
    const value = Array.from({ length: 501 }, (_, i) => `v${i}`);
    expect(() => buildSelect('s2b', 'Customer', readable, { ...base, filters: [{ field: 'txt01', op: 'in', value }] }, [{}])).toThrow(/too many/i);
  });
  test('id is always selected', () => {
    const noId = readable.filter((f) => f.code !== 'id');
    const q = buildSelect('s2b', 'Customer', noId, base, [{}]);
    expect(q.text.slice(0, q.text.indexOf(' FROM '))).toContain('[id]');
  });
  test('decimal filters compare against CAST(@p AS decimal(p,s)) with an NVarChar parameter', () => {
    const q = buildSelect('s2b', 'Customer', readable, { ...base, filters: [{ field: 'num01', op: 'gt', value: '12.5' }] }, [{}]);
    expect(q.text).toMatch(/\[num01\] > CAST\(@p\d+ AS decimal\(18,2\)\)/);
    const p = Object.values(q.params).find((x) => x.value === '12.5')!;
    const t = typeof p.type === 'function' ? p.type() : p.type;
    expect(t.type).toBe(sql.NVarChar);
  });
  test('decimals are read back as strings', () => {
    expect(buildSelect('s2b', 'Customer', readable, base, [{}]).text).toContain('CONVERT(nvarchar(60), [num01]) AS [num01]');
  });
  test('search adds escaped code/name prefix predicates; a leading * matches anywhere', () => {
    const q = buildSelect('s2b', 'Customer', readable, { ...base, search: '50%_off' }, [{}]);
    expect(q.text).toMatch(/\(\[code\] LIKE @p\d+ ESCAPE '\\' OR \[name\] LIKE @p\d+ ESCAPE '\\'\)/);
    expect(Object.values(q.params).map((p) => p.value)).toContain('50\\%\\_off%');
    const anywhere = buildSelect('s2b', 'Customer', readable, { ...base, search: '*50%' }, [{}]);
    expect(Object.values(anywhere.params).map((p) => p.value)).toContain('%50\\%%');
  });
  test('attribute codes colliding with system columns are reserved', () => {
    expect(RESERVED_ATTRIBUTE_CODES.has('modifiedat')).toBe(true);
    expect(RESERVED_ATTRIBUTE_CODES.has('status')).toBe(true);
  });
  // Functions keep their own Sets (no runtime import from shared); ops use the shared arrays. They must agree.
  test('shared reserved attribute codes equal the functions set', () =>
    expect([...SHARED_RESERVED].sort()).toEqual([...RESERVED_ATTRIBUTE_CODES].sort()));
  test('shared reserved schemas equal the functions set', () =>
    expect([...SHARED_RESERVED_SCHEMAS].sort()).toEqual([...RESERVED_SCHEMAS].sort()));
});

describe('columnType (pure)', () => {
  const f = (x: Partial<FieldDef>): FieldDef => ({ code: 'a', type: 'text', mandatory: false, ...x });
  test('rejects non-integer or out-of-range decimal precision/scale', () => {
    const bad = [
      { precision: '18,2) NULL; DROP TABLE x;--' as unknown as number, scale: 2 },
      { precision: 39, scale: 2 }, { precision: 0, scale: 0 }, { precision: 10, scale: 11 }, { precision: 10, scale: 1.5 },
    ];
    for (const b of bad) expect(() => columnType(f({ type: 'decimal', ...b }))).toThrow(/precision|scale/i);
  });
  test('rejects unknown attribute type', () => {
    expect(() => columnType(f({ type: 'blob' as FieldDef['type'] }))).toThrow(/type/i);
  });
  test('text longer than 4000 or without a length maps to nvarchar(max), never silently shorter', () => {
    expect(columnType(f({ length: 10_000 }))).toBe('nvarchar(max)');
    expect(columnType(f({}))).toBe('nvarchar(max)');
    expect(columnType(f({ length: 20 }))).toBe('nvarchar(20)');
    expect(() => columnType(f({ length: 0 }))).toThrow(/length/i);
  });
  test('dates use millisecond precision; references hold the referenced code', () => {
    expect(columnType(f({ type: 'date' }))).toBe('datetime2(3)');
    expect(columnType(f({ type: 'reference' }))).toBe('nvarchar(100)');
  });
  test('reserved schema refused', () => {
    expect(() => schemaIdent('mdm')).toThrow(/reserved/i);
    expect(() => schemaIdent('PUB')).toThrow(/Reserved/);
    expect(schemaIdent('crm')).toBe('[crm]');
  });
});
