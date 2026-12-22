import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { AttributeDto, BusinessRuleDto, Condition, RuleAction } from '@rayfin-app/shared';
import { checkDefinition, evaluateRules } from '../../functions/src/mdm/rules.js';
import { convertPackage, type MdsConversion } from '../../ops/src/mds.js';
import { br, pkg, type Item, type Node, type Rule } from './mds-pkg.js';

/** The rules of an entity; every converted rule must be one the server accepts, or an import would stop half applied. */
function rulesOf(c: MdsConversion, code: string) {
  for (const e of c.config.models[0].entities) {
    const names = (e.businessRules ?? []).map((r) => r.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const r of e.businessRules ?? []) {
      expect(checkDefinition(r.definition, e.attributes as unknown as AttributeDto[])).toEqual([]);
      expect(r.definition.severity).toBe('warning');
      expect(r.name.length).toBeLessThanOrEqual(200);
      expect((r.description ?? '').length).toBeLessThanOrEqual(1000);
    }
  }
  return c.config.models[0].entities.find((e) => e.code === code)!.businessRules ?? [];
}
const convert = (...rules: Partial<Rule>[]) => {
  const c = convertPackage(pkg('M', [{ name: 'T' }, { name: 'E', attrs: [
    { name: 'Color', info: 10 }, { name: 'Class', info: 10 }, { name: 'Amount', dataType: 'Number', info: 0 }, { name: 'Day', dataType: 'DateTime', info: 0 },
    { name: 'Kind', domain: 'T' }, { name: 'Manager', domain: 'E' }, { name: 'Doc', type: 'File' },
  ] }], '', rules.map((r) => br({ name: 'R', entity: 'E', then: [INVALID], ...r })).join('')));
  expect(c.errors).toEqual([]);
  return { rules: rulesOf(c, 'E'), report: c.report.filter((r) => /business rule/.test(r.object)) };
};
const INVALID: Item = { op: 'Invalid', attr: 'Class' };
const RED: Item = { op: 'IsEqual', attr: 'Color', args: [{ value: 'Red' }] };
const red: Condition = { field: 'Color', op: 'eq', to: { value: 'Red' } };
const one = (i: Item): Node => ({ op: 'And', conditions: [i] });

describe('conditions', () => {
  const blue = { value: 'Blue' };
  test.each<[string, Item, Condition]>([
    ['IsEqual', RED, red],
    ['IsEqual attribute', { op: 'IsEqual', attr: 'Color', args: [{ attr: 'Class' }] }, { field: 'Color', op: 'eq', to: { field: 'Class' } }],
    ['IsEqual Blank', { op: 'IsEqual', attr: 'Name', args: ['blank'] }, { field: 'name', op: 'blank' }],
    ['IsEqual domain member', { op: 'IsEqual', attr: 'Kind', args: [{ memberCode: 'k1' }] }, { field: 'Kind', op: 'eq', to: { value: 'k1' } }],
    ['IsEqual domain Code', { op: 'IsEqual', attr: ['Kind', 'Code'], args: [{ value: '1' }] }, { field: 'Kind', op: 'eq', to: { value: '1' } }],
    ['IsNotEqual', { op: 'IsNotEqual', attr: 'Color', args: [blue] }, { field: 'Color', op: 'ne', to: blue }],
    ['IsNotEqual Blank', { op: 'IsNotEqual', attr: 'Color', args: ['blank'] }, { field: 'Color', op: 'notBlank' }],
    ['IsGreaterThan', { op: 'IsGreaterThan', attr: 'Amount', args: [{ value: '5' }] }, { field: 'Amount', op: 'gt', to: { value: '5' } }],
    ['IsGreaterThanOrEqual', { op: 'IsGreaterThanOrEqual', attr: 'Amount', args: [{ value: '-5' }] }, { field: 'Amount', op: 'ge', to: { value: '-5' } }],
    ['IsLessThan', { op: 'IsLessThan', attr: 'Day', args: [{ value: '2020-01-31T00:00:00' }] }, { field: 'Day', op: 'lt', to: { value: '2020-01-31' } }],
    ['IsLessThanOrEqual', { op: 'IsLessThanOrEqual', attr: 'Day', args: [{ value: '2020-01-31' }] }, { field: 'Day', op: 'le', to: { value: '2020-01-31' } }],
    ['IsBetween', { op: 'IsBetween', attr: 'Amount', args: [{ value: '9', as: 'RangeHigh' }, { value: '1', as: 'RangeLow' }] }, { field: 'Amount', op: 'between', from: { value: '1' }, to: { value: '9' } }],
    ['IsNotBetween', { op: 'IsNotBetween', attr: 'Amount', args: [{ value: '1' }, { value: '9' }] }, { not: { field: 'Amount', op: 'between', from: { value: '1' }, to: { value: '9' } } }],
    ['Contains', { op: 'Contains', attr: 'Color', args: [blue] }, { field: 'Color', op: 'contains', to: blue }],
    ['NotContains', { op: 'NotContains', attr: 'Color', args: [blue] }, { not: { field: 'Color', op: 'contains', to: blue } }],
    ['StartsWith', { op: 'StartsWith', attr: 'Color', args: [blue] }, { field: 'Color', op: 'startsWith', to: blue }],
    ['NotStartsWith', { op: 'NotStartsWith', attr: 'Color', args: [blue] }, { not: { field: 'Color', op: 'startsWith', to: blue } }],
    ['EndsWith', { op: 'EndsWith', attr: 'Color', args: [blue] }, { field: 'Color', op: 'endsWith', to: blue }],
    ['NotEndsWith', { op: 'NotEndsWith', attr: 'Color', args: [blue] }, { not: { field: 'Color', op: 'endsWith', to: blue } }],
    ['ContainsPattern', { op: 'ContainsPattern', attr: 'Color', args: [{ value: '^B\\d+$' }] }, { field: 'Color', op: 'matches', pattern: '^B\\d+$' }],
    ['NotContainsPattern', { op: 'NotContainsPattern', attr: 'Color', args: [{ value: '^B' }] }, { not: { field: 'Color', op: 'matches', pattern: '^B' } }],
  ])('%s', (_, item, when) => {
    expect(convert({ when: one(item) }).rules).toEqual([expect.objectContaining({
      name: 'R', enabled: true, priority: 10, definition: { when, then: [{ kind: 'invalid', field: 'Class' }], else: [], severity: 'warning' },
    })]);
  });

  test('nested And, Or and Not nodes', () => {
    const { rules } = convert({ when: { op: 'Or', conditions: [RED], children: [
      { op: 'And', conditions: [RED, { ...RED, attr: 'Class' }] }, { op: 'Not', conditions: [RED, { ...RED, attr: 'Class' }] }, { op: 'Not', conditions: [RED] },
    ] } });
    const both = { all: [red, { ...red, field: 'Class' }] };
    expect(rules[0].definition.when).toEqual({ any: [red, both, { not: both }, { not: red }] });
  });

  test('no condition means always; the MDS text becomes the description', () => {
    expect(convert({}).rules[0]).toMatchObject({ description: 'MDS: Always ACTION TEXT', definition: { when: null } });
    expect(convert({ when: one(RED), else: [INVALID] }).rules[0].description).toBe('MDS: If CONDITION TEXT then ACTION TEXT else ELSE TEXT');
  });
});

describe('actions', () => {
  test.each<[string, Item, RuleAction[]]>([
    ['DefaultsToValue', { op: 'DefaultsToValue', attr: 'Color', args: [{ value: 'Red' }] }, [{ kind: 'default', field: 'Color', to: { value: 'Red' } }]],
    ['EqualsValue', { op: 'EqualsValue', attr: 'Amount', args: [{ value: '0' }] }, [{ kind: 'derive', field: 'Amount', parts: [{ value: '0' }] }]],
    ['EqualsValue Blank', { op: 'EqualsValue', attr: 'Color', args: ['blank'] }, [{ kind: 'derive', field: 'Color', parts: [{ value: null }] }]],
    ['EqualsConcatenatedValue', { op: 'EqualsConcatenatedValue', attr: 'Name', args: [{ attr: 'Color' }, { value: ' ' }, { attr: 'Class' }] },
      [{ kind: 'derive', field: 'name', parts: [{ field: 'Color' }, { value: ' ' }, { field: 'Class' }] }]],
    ['Mandatory', { op: 'Mandatory', attr: 'Color' }, [{ kind: 'required', field: 'Color' }]],
    ['Invalid', { op: 'Invalid', attr: 'Color' }, [{ kind: 'invalid', field: 'Color' }]],
    ['MustBeEqual', { op: 'MustBeEqual', attr: 'Color', args: [{ attr: 'Class' }] }, [{ kind: 'compare', field: 'Color', op: 'eq', to: { field: 'Class' } }]],
    ['MustBeEqual Blank', { op: 'MustBeEqual', attr: 'Color', args: ['blank'] }, [{ kind: 'compare', field: 'Color', op: 'eq', to: { value: null } }]],
    ['MustBeGreaterThan', { op: 'MustBeGreaterThan', attr: 'Amount', args: [{ value: '1' }] }, [{ kind: 'compare', field: 'Amount', op: 'gt', to: { value: '1' } }]],
    ['MustBeGreaterThanOrEqual', { op: 'MustBeGreaterThanOrEqual', attr: 'Amount', args: [{ value: '1' }] }, [{ kind: 'compare', field: 'Amount', op: 'ge', to: { value: '1' } }]],
    ['MustBeLessThan', { op: 'MustBeLessThan', attr: 'Amount', args: [{ value: '1' }] }, [{ kind: 'compare', field: 'Amount', op: 'lt', to: { value: '1' } }]],
    ['MustBeLessThanOrEqual', { op: 'MustBeLessThanOrEqual', attr: 'Amount', args: [{ value: '1' }] }, [{ kind: 'compare', field: 'Amount', op: 'le', to: { value: '1' } }]],
    ['MustBeBetween', { op: 'MustBeBetween', attr: 'Amount', args: [{ value: '1' }, { value: '9' }] },
      [{ kind: 'compare', field: 'Amount', op: 'ge', to: { value: '1' } }, { kind: 'compare', field: 'Amount', op: 'le', to: { value: '9' } }]],
    ['MinimumLength', { op: 'MinimumLength', attr: 'Color', args: [{ value: '2', as: 'Length' }] }, [{ kind: 'length', field: 'Color', min: 2 }]],
    ['MaximumLength', { op: 'MaximumLength', attr: 'Color', args: [{ value: '5', as: 'Length' }] }, [{ kind: 'length', field: 'Color', max: 5 }]],
    ['MustContainPattern', { op: 'MustContainPattern', attr: 'Color', args: [{ value: '[A-Z]' }] }, [{ kind: 'pattern', field: 'Color', pattern: '[A-Z]' }]],
  ])('%s', (_, item, then) => {
    expect(convert({ when: one(RED), then: [item] }).rules.map((r) => r.definition)).toEqual([{ when: red, then, else: [], severity: 'warning' }]);
  });

  test('AllowableValues: not valid when filled and none of the values', () => {
    const item: Item = { op: 'AllowableValues', attr: 'Class', args: [{ value: 'H' }, { value: 'L' }] };
    const extra = [{ field: 'Class', op: 'notBlank' }, { not: { any: [{ field: 'Class', op: 'eq', to: { value: 'H' } }, { field: 'Class', op: 'eq', to: { value: 'L' } }] } }];
    const then = [{ kind: 'invalid', field: 'Class' }];
    expect(convert({ then: [item] }).rules[0].definition).toMatchObject({ when: { all: extra }, then });
    expect(convert({ when: one(RED), then: [item] }).rules[0].definition).toMatchObject({ when: { all: [red, ...extra] }, then });
  });

  test('DefaultsToConcatenatedValue: derived only while the target is blank', () => {
    const { rules } = convert({ then: [{ op: 'DefaultsToConcatenatedValue', attr: 'Name', args: [{ attr: 'Color' }, { attr: 'Class' }] }] });
    expect(rules[0].definition).toMatchObject({ when: { field: 'name', op: 'blank' }, then: [{ kind: 'derive', field: 'name', parts: [{ field: 'Color' }, { field: 'Class' }] }] });
  });
});

describe('order, splitting, else, status', () => {
  const DEFAULT: Item = { op: 'DefaultsToValue', attr: 'Color', args: [{ value: 'Red' }] };
  const CHANGE: Item = { op: 'EqualsValue', attr: 'Amount', args: [{ value: '0' }] };

  test('defaults, then changes, then checks, each by MDS priority', () => {
    const { rules } = convert({ name: 'check', priority: 1 }, { name: 'change', priority: 2, then: [CHANGE] }, { name: 'default b', priority: 30, then: [DEFAULT] }, { name: 'default a', priority: 4, then: [DEFAULT] });
    expect(rules.map((r) => [r.name, r.priority])).toEqual([['default a', 10], ['default b', 20], ['change', 30], ['check', 40]]);
  });

  test('a rule with several kinds of action is split and reported', () => {
    const { rules, report } = convert({ when: one({ ...RED, attr: 'Class' }), then: [INVALID, CHANGE, DEFAULT] });
    expect(rules.map((r) => r.name)).toEqual(['R (defaults)', 'R (changes)', 'R (checks)']);
    expect(rules.every((r) => JSON.stringify(r.definition.when) === JSON.stringify({ ...red, field: 'Class' }))).toBe(true);
    expect(report).toEqual([expect.objectContaining({ kind: 'changed', object: 'business rule E.R', detail: expect.stringContaining('split into 3') })]);
  });

  test('split names that clash with another rule stay unique', () => {
    const { rules } = convert({ then: [INVALID, CHANGE] }, { name: 'r (checks)' }, { name: 'r' });
    expect(rules.map((r) => r.name).sort()).toEqual(['R (changes)', 'R (checks) (2)', 'r', 'r (checks)'].sort());
  });

  test('a name of 200 characters still splits within the limit', () => {
    expect(convert({ name: 'x'.repeat(200), then: [INVALID, CHANGE] }).rules).toHaveLength(2);
  });

  test('else stays else in the same phase, and becomes "not" on its own', () => {
    expect(convert({ when: one(RED), else: [{ op: 'Mandatory', attr: 'Class' }] }).rules.map((r) => r.definition))
      .toEqual([{ when: red, then: [{ kind: 'invalid', field: 'Class' }], else: [{ kind: 'required', field: 'Class' }], severity: 'warning' }]);
    expect(convert({ when: one(RED), else: [CHANGE] }).rules.map((r) => r.definition.when)).toEqual([{ not: red }, red]);
  });

  test('else without a condition never runs: left out and reported, even when it could not convert', () => {
    const { rules, report } = convert({ else: [{ op: 'Unique', attr: 'Color' }] });
    expect(rules).toHaveLength(1);
    expect(rules[0].definition.else).toEqual([]);
    expect(report).toEqual([expect.objectContaining({ kind: 'changed', detail: expect.stringContaining('else') })]);
  });

  test.each(['Excluded', 'PendingActivation', 'PendingChanges', 'PendingExclusion', 'PendingDeletion'])('%s arrives disabled and reported', (status) => {
    const { rules, report } = convert({ status });
    expect(rules.map((r) => r.enabled)).toEqual([false]);
    expect(report).toEqual([expect.objectContaining({ kind: 'changed', detail: expect.stringContaining(status) })]);
  });

  test('a rule that sets a value from a self-reference arrives disabled; a check on one stays enabled', () => {
    const when = one({ op: 'IsEqual', attr: 'Manager', args: ['blank'] });
    const set = convert({ when, then: [DEFAULT] });
    expect(set.rules.map((r) => r.enabled)).toEqual([false]);
    expect(set.report).toEqual([expect.objectContaining({ kind: 'changed', detail: expect.stringContaining('Manager') })]);
    expect(convert({ when }).rules.map((r) => r.enabled)).toEqual([true]);
  });
});

// Each part of a split rule tests the condition again, on the row as the parts before it left it.
describe('a split rule whose earlier part changes what its condition reads is skipped', () => {
  const blank = one({ op: 'IsEqual', attr: 'Color', args: ['blank'] });
  const color: Item = { op: 'DefaultsToValue', attr: 'Color', args: [{ value: 'Red' }] };
  const joined = (attr: string): Item => ({ op: 'DefaultsToConcatenatedValue', attr, args: [{ attr: 'Class' }, { value: 'x' }] });
  test.each<[string, Partial<Rule>]>([
    ['same kind of action', { when: blank, then: [color, joined('Name')] }],
    ['then and else', { when: blank, then: [joined('Color')], else: [joined('Name')] }],
    ['a default, then a change', { when: blank, then: [color], else: [{ op: 'EqualsValue', attr: 'Class', args: [{ value: 'X' }] }] }],
    ['a default, then a check', { when: blank, then: [color, INVALID] }],
  ])('%s', (_, rule) => {
    const { rules, report } = convert(rule);
    expect(rules).toEqual([]);
    expect(report).toEqual([expect.objectContaining({ kind: 'notMigrated', detail: expect.stringMatching(/changes Color/) })]);
  });

  test('it still converts when only the last part writes the field, or nothing is split', () => {
    expect(convert({ when: blank, then: [color] }).rules).toHaveLength(1);
    expect(convert({ when: blank, then: [{ op: 'DefaultsToValue', attr: 'Class', args: [{ value: 'H' }] }, { op: 'EqualsValue', attr: 'Color', args: [{ value: 'Red' }] }] }).rules).toHaveLength(2);
  });
});

describe('patterns', () => {
  const pat = (value: string) => convert({ when: one({ op: 'ContainsPattern', attr: 'Color', args: [{ value }] }) });
  test.each(['^[A-Z]{2}-[0-9]{4}$', '^(?:a|b)+$', '^(?=x)(?<y>x)$', '[\\]\\-[]', '^\\d+$', '[a\\-[]'])('%s converts, enabled', (p) => {
    const { rules, report } = pat(p);
    expect(rules.map((r) => r.enabled)).toEqual([true]);
    expect(report).toEqual([]);
  });
  test.each(['[]a]', '^[^]a]+$', '(?i:abc)', '(?-i:abc)', '(a)|b\\1', '[a-z-[aeiou]]'])('%s is skipped: .NET reads it differently', (p) => {
    const { rules, report } = pat(p);
    expect(rules).toEqual([]);
    expect(report).toEqual([expect.objectContaining({ kind: 'notMigrated', detail: expect.stringMatching(/pattern/) })]);
  });
  test.each(['^\\w+$', '\\bRed', '[\\W]', '\\B'])('%s arrives disabled: letters outside A to Z count differently', (p) => {
    const { rules, report } = pat(p);
    expect(rules.map((r) => r.enabled)).toEqual([false]);
    expect(report).toEqual([expect.objectContaining({ kind: 'changed', detail: expect.stringMatching(/A to Z/) })]);
  });
  test('an action pattern is treated the same', () => {
    expect(convert({ then: [{ op: 'MustContainPattern', attr: 'Color', args: [{ value: '^\\w+$' }] }] }).rules.map((r) => r.enabled)).toEqual([false]);
  });
});

describe('skipped whole and reported', () => {
  const when = (op: string, attr: Item['attr'], ...args: NonNullable<Item['args']>) => ({ when: one({ op, attr, args }) });
  const then = (op: string, attr: Item['attr'], ...args: NonNullable<Item['args']>) => ({ then: [INVALID, { op, attr, args }] });
  test.each<[string, Partial<Rule>, RegExp]>([
    ...['Unique', 'DefaultsToGeneratedValue', 'StartSiteWorkflow', 'UserDefinedScript'].map((op): [string, Partial<Rule>, RegExp] => [op, then(op, 'Color', { value: '1' }), new RegExp(op)]),
    ...['HasChanged', 'NotChanged', 'ContainsSubset', 'NotContainsSubset', 'UserDefinedScript'].map((op): [string, Partial<Rule>, RegExp] => [`condition ${op}`, when(op, 'Color', { value: '1' }), new RegExp(op)]),
    ['a lookup other than Code', when('IsEqual', ['Kind', 'Name'], { value: 'x' }), /Kind\.Name/],
    ['an attribute that did not migrate', when('IsEqual', 'Doc', 'blank'), /Doc/],
    ['an unknown attribute as value', then('EqualsValue', 'Color', { attr: 'EnterUser' }), /EnterUser/],
    ['a corrupted action', { then: [{ ...INVALID, corrupted: true }] }, /corrupted/],
    ['setting the code', then('EqualsValue', 'Code', { value: 'x' }), /code/i],
    ['ordering against Blank', when('IsGreaterThan', 'Amount', 'blank'), /blank/i],
    ['text comparison against Blank', when('Contains', 'Color', 'blank'), /blank/i],
    ['a check ordering against Blank', then('MustBeLessThan', 'Amount', 'blank'), /blank/i],
    ['a number with too many decimals', then('EqualsValue', 'Amount', { value: '7.5' }), /7\.5/],
    ['a number with too many digits', when('IsEqual', 'Amount', { value: '9'.repeat(39) }), /does not fit/],
    ['a number that is not one', when('IsEqual', 'Amount', { value: 'many' }), /many/],
    ['a date with a time', when('IsEqual', 'Day', { value: '2020-01-31T10:00:00' }), /2020-01-31T10/],
    ['a date in another format', when('IsEqual', 'Day', { value: '1/31/2020' }), /1\/31\/2020/],
    ['a date that does not exist', when('IsEqual', 'Day', { value: '2020-02-31' }), /2020-02-31/],
    ['a default longer than the text', then('DefaultsToValue', 'Color', { value: 'x'.repeat(11) }), /longer/],
    ['a text operator on a number', when('Contains', 'Amount', { value: '1' }), /text/],
    ['a length on a date', then('MaximumLength', 'Day', { value: '3' }), /text/],
    ['a length that is not a number', then('MaximumLength', 'Color', { value: 'x' }), /length/],
    ['a pattern over 200 characters', when('ContainsPattern', 'Color', { value: 'x'.repeat(201) }), /200/],
    ['a pattern JavaScript refuses', when('ContainsPattern', 'Color', { value: '(?i)x' }), /pattern/],
    ['.NET anchors', when('ContainsPattern', 'Color', { value: '\\A[A-Z]+\\Z' }), /pattern/],
    ['.NET categories', when('ContainsPattern', 'Color', { value: '\\p{Lu}' }), /pattern/],
    ['.NET class subtraction', when('ContainsPattern', 'Color', { value: '[a-z-[aeiou]]' }), /pattern/],
    ['a missing value', when('IsEqual', 'Color'), /value/],
    ['a value list in one text', then('AllowableValues', 'Class', { value: 'H,M,L' }), /H,M,L/],
  ])('%s', (_, rule, reason) => {
    const { rules, report } = convert(rule);
    expect(rules).toEqual([]);
    expect(report).toEqual([expect.objectContaining({ kind: 'notMigrated', object: 'business rule E.R', detail: expect.stringMatching(reason) })]);
    expect(report[0].detail).toContain('ACTION TEXT');
  });

  test('an escaped backslash before a letter is not a .NET anchor', () => {
    expect(convert(when('ContainsPattern', 'Color', { value: 'C:\\\\Apps' })).rules).toHaveLength(1);
  });

  test('conditions nested deeper than the server allows', () => {
    let n: Node = one(RED);
    for (let i = 0; i < 6; i++) n = { op: 'Or', children: [n, { op: 'And', children: [n, one(INVALID_COND)] }] };
    expect(convert({ when: n }).report).toEqual([expect.objectContaining({ kind: 'notMigrated', detail: expect.stringMatching(/nested/) })]);
  });

  test('a condition in the MDS text that is missing from the package', () => {
    const { rules, report } = convert({ when: { op: 'NotSpecified' } });
    expect(rules).toEqual([]);
    expect(report).toEqual([expect.objectContaining({ kind: 'notMigrated', detail: expect.stringMatching(/condition is missing/) })]);
  });

  test('a rule on consolidated members', () => {
    expect(convert({ memberType: 'Consolidated' })).toEqual({ rules: [], report: [expect.objectContaining({ kind: 'notMigrated', epic: 'E10b' })] });
  });

  test('a rule on an entity not in the package', () => {
    expect(convert({ entity: 'Ghost' }).report).toEqual([expect.objectContaining({ kind: 'notMigrated', object: 'business rule Ghost.R' })]);
  });
});
const INVALID_COND: Item = { op: 'IsNotEqual', attr: 'Class', args: ['blank'] };

describe('Northwind', () => {
  test.each([['ProductNW', 'Product', 2], ['CustomerNW', 'Customer', 1], ['EmployeeNW', 'Employee', 2], ['Holidays', 'Holidays', 3]] as const)(
    '%s: every rule converts; no member breaks one or is changed by one', (name, entity, count) => {
      const c = convertPackage(readFileSync(new URL(`../../../../samples/mds/northwind/${name}.pkg`, import.meta.url), 'utf8'));
      const rules = rulesOf(c, entity);
      expect(rules).toHaveLength(count);
      expect(rules.every((r) => r.enabled)).toBe(true);
      expect(c.report.filter((r) => /business rule/.test(r.object) && r.kind === 'notMigrated')).toEqual([]);
      const attrs = c.config.models[0].entities.find((e) => e.code === entity)!.attributes as unknown as AttributeDto[];
      expect(c.members[entity].length).toBeGreaterThan(0);
      for (const m of c.members[entity]) {
        const out = evaluateRules(rules.map((r, i): BusinessRuleDto => ({ ...r, id: String(i), updatedBy: '', updatedAt: '' })), m, attrs, 'save');
        expect(out).toEqual({ row: m, errors: [], warnings: [] });
      }
    });
});
