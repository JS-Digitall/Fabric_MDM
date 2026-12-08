import { describe, expect, test } from 'vitest';
import type { AttributeDto, DataType, DuplicateRuleDto } from '@rayfin-app/shared';
import { matchDuplicates, normalize, ruleErrors, similarity, valueKey, type PoolRow } from '../../functions/src/mdm/duplicates.js';

describe('normalize', () => {
  test('lower-cases, drops punctuation and collapses spacing', () => {
    expect(normalize('  ACME  GmbH. ')).toBe('acme gmbh');
  });
  test('strips accents and treats symbols as spaces', () => {
    expect(normalize('Müller & Söhne')).toBe('muller sohne');
  });
});

describe('similarity', () => {
  test('equal strings are 1, one substitution in 9 characters is 8/9', () => {
    expect(similarity('acme', 'acme')).toBe(1);
    expect(similarity('acme gmbh', 'acme gmbx')).toBeCloseTo(8 / 9);
    expect(similarity('', '')).toBe(1);
  });
});

describe('valueKey', () => {
  test('exact text ignores case and outer spaces but not accents', () => {
    expect(valueKey('text', 'exact', 'ACME ')).toBe('acme');
    expect(valueKey('text', 'exact', 'Müller')).not.toBe(valueKey('text', 'exact', 'Muller'));
  });
  test('normalized text strips accents', () => {
    expect(valueKey('text', 'normalized', 'Müller')).toBe('muller');
  });
  test('decimals and dates written differently key the same', () => {
    expect(valueKey('decimal', 'exact', '12.50')).toBe(valueKey('decimal', 'exact', '12.5'));
    expect(valueKey('date', 'exact', '2024-01-01T00:00:00.000Z')).toBe('2024-01-01');
    expect(valueKey('date', 'exact', '2024-01-01')).toBe('2024-01-01');
  });
  test('blank values have no key; false does', () => {
    expect(valueKey('text', 'exact', '  ')).toBeNull();
    expect(valueKey('int', 'exact', null)).toBeNull();
    expect(valueKey('bool', 'exact', false)).toBe('false');
  });
});

const types: Record<string, DataType> = { name: 'text', city: 'text', credit: 'decimal' };
const rule = (name: string, fields: DuplicateRuleDto['fields']): DuplicateRuleDto => ({ id: name, name, fields });
const row = (code: string, name: string | null, values: PoolRow['values'] = {}, status: PoolRow['status'] = 'active'): PoolRow => ({ code, name, status, values });

describe('matchDuplicates', () => {
  const both = rule('Name and city', [{ field: 'name', method: 'normalized' }, { field: 'city', method: 'exact' }]);
  test('a rule matches only when all its fields match', () => {
    const pool = [row('A', 'Acme', { city: 'Berlin' }), row('B', 'Acme', { city: 'Bonn' })];
    expect(matchDuplicates([both], types, { name: 'ACME', values: { city: 'berlin' } }, pool).map((m) => m.code)).toEqual(['A']);
  });
  test('any rule matches, and every matching rule is listed', () => {
    const byName = rule('Name', [{ field: 'name', method: 'normalized' }]);
    const byCredit = rule('Credit', [{ field: 'credit', method: 'exact' }]);
    const m = matchDuplicates([byName, byCredit], types, { name: 'Acme', values: { credit: '10.0' } }, [row('A', 'acme', { credit: '10' }), row('B', 'Beta', { credit: '10.00' })]);
    expect(m).toEqual([
      { code: 'A', name: 'acme', status: 'active', score: 1, rules: ['Name', 'Credit'] },
      { code: 'B', name: 'Beta', status: 'active', score: 1, rules: ['Credit'] },
    ]);
  });
  test('fuzzy matches a typo above the threshold and scores the similarity', () => {
    const fuzzy = rule('Similar name', [{ field: 'name', method: 'fuzzy', threshold: 0.85 }]);
    const m = matchDuplicates([fuzzy], types, { name: 'Acme Trading GmbH', values: {} }, [row('A', 'Acme Tradng GmbH'), row('B', 'Beta')]);
    expect(m.map((x) => x.code)).toEqual(['A']);
    expect(m[0].score).toBeCloseTo(16 / 17);
  });
  test('a rule scores its weakest field and matches sort by score', () => {
    const r = rule('R', [{ field: 'name', method: 'fuzzy', threshold: 0.5 }, { field: 'city', method: 'exact' }]);
    const m = matchDuplicates([r], types, { name: 'abcd', values: { city: 'X' } }, [row('A', 'abcx', { city: 'x' }), row('B', 'abcd', { city: 'X' })]);
    expect(m.map((x) => [x.code, x.score])).toEqual([['B', 1], ['A', 0.75]]);
  });
  test('a blank candidate field matches nothing', () => {
    expect(matchDuplicates([both], types, { name: 'Acme', values: { city: ' ' } }, [row('A', 'Acme', { city: ' ' })])).toEqual([]);
  });
  test('retired members and the candidate itself are not candidates', () => {
    const byName = rule('Name', [{ field: 'name', method: 'exact' }]);
    const pool = [row('c1', 'Acme'), row('R', 'Acme', {}, 'retired'), row('C2', 'Acme')];
    expect(matchDuplicates([byName], types, { code: 'C1', name: 'Acme', values: {} }, pool).map((m) => m.code)).toEqual(['C2']);
  });
});

const attr = (code: string, dataType: DataType): AttributeDto => ({
  code, name: code, dataType, mandatory: false, defaultValue: null, displayOrder: 0, displayWidth: null, description: null,
  reference: null, isSensitive: false, access: 'write', filterable: true,
});
const attrs = [attr('city', 'text'), attr('credit', 'decimal')];
const errs = (input: { name: unknown; fields: unknown }, others: DuplicateRuleDto[] = []) =>
  ruleErrors(attrs, others, input).map((e) => `${e.field}:${e.message}`);

describe('ruleErrors', () => {
  test('a valid rule has no errors', () => {
    expect(errs({ name: 'Same', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.9 }, { field: 'city', method: 'exact' }] })).toEqual([]);
  });
  test('name is required and unique ignoring case', () => {
    expect(errs({ name: ' ', fields: [{ field: 'city', method: 'exact' }] })).toEqual(['name:Name is required (max 200 characters)']);
    expect(errs({ name: 'same', fields: [{ field: 'city', method: 'exact' }] }, [rule('Same', [])])).toEqual(['name:A rule with this name already exists']);
  });
  test('1 to 5 fields', () => {
    expect(errs({ name: 'R', fields: [] })).toEqual(['fields:Use 1 to 5 fields']);
    expect(errs({ name: 'R', fields: Array.from({ length: 6 }, () => ({ field: 'city', method: 'exact' })) })).toEqual(['fields:Use 1 to 5 fields']);
  });
  test('unknown fields, code, and repeats are refused', () => {
    expect(errs({ name: 'R', fields: [{ field: 'nope', method: 'exact' }, { field: 'code', method: 'exact' }] }))
      .toEqual(['fields.0:Unknown field nope', 'fields.1:Unknown field code']);
    expect(errs({ name: 'R', fields: [{ field: 'city', method: 'exact' }, { field: 'city', method: 'normalized' }] })).toEqual(['fields.1:city is used twice']);
  });
  test('similar matching only on text, with a threshold of 50% to 100%', () => {
    expect(errs({ name: 'R', fields: [{ field: 'credit', method: 'fuzzy' }] })).toEqual(['fields.0:Similar matching only works on text']);
    expect(errs({ name: 'R', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.4 }] })).toEqual(['fields.0:Similarity must be between 50% and 100%']);
    expect(errs({ name: 'R', fields: [{ field: 'name', method: 'bogus' }] })).toEqual(['fields.0:Unknown method']);
  });
});

describe('matchDuplicates performance', () => {
  test('one fuzzy rule: 20 candidates against 50,000 members within 6 s', () => {
    const rules: DuplicateRuleDto[] = [{ id: 'r', name: 'Similar', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.85 }] }];
    const word = (i: number) => `Company ${(i * 7919).toString(36)} Holding ${(i * 104729).toString(36)} GmbH`;
    const pool: PoolRow[] = Array.from({ length: 50_000 }, (_, i) => ({ code: `M${i}`, name: word(i), status: 'active', values: {} }));
    const start = performance.now();
    for (let i = 0; i < 20; i++) matchDuplicates(rules, { name: 'text' }, { name: word(i * 2_500), values: {} }, pool);
    expect(performance.now() - start).toBeLessThan(6_000) // ~1.5 s alone; headroom for the parallel full suite, still catches the old 11 s;
  });
});

describe('fuzzy threshold boundary', () => {
  test('3 edits in 20 characters is exactly 85% and matches at 0.85, not at 0.86', () => {
    const pool: PoolRow[] = [{ code: 'A', name: 'abcdefghijklmnopqrst', status: 'active', values: {} }];
    const rule = (threshold: number): DuplicateRuleDto[] => [{ id: 'r', name: 'S', fields: [{ field: 'name', method: 'fuzzy', threshold }] }];
    const candidate = { name: 'abcdefghijklmnopqXYZ', values: {} };
    expect(matchDuplicates(rule(0.85), { name: 'text' }, candidate, pool).map((x) => x.score)).toEqual([0.85]);
    expect(matchDuplicates(rule(0.86), { name: 'text' }, candidate, pool)).toEqual([]);
  });
});