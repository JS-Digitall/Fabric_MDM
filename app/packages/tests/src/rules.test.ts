import { describe, expect, test } from 'vitest';
import type { AttributeDto, BusinessRuleDto, Condition, DataType, RuleAction, RuleDefinition } from '@rayfin-app/shared';
import { checkDefinition, evaluateRules, issuesJson, maskIssues, rulesUsing, statusOf, type RuleRow } from '../../functions/src/mdm/rules.js';
import type { Matcher } from '../../functions/src/mdm/pattern.js';
import { toMember } from '../../functions/src/mdm/member-core.js';

const a = (code: string, dataType: DataType, x: Partial<AttributeDto> = {}) => ({
  code, name: code, dataType, mandatory: false, defaultValue: null, displayOrder: 0, displayWidth: null, description: null,
  reference: null, isSensitive: false, access: 'write', filterable: true, ...x,
}) as AttributeDto;
const attrs = [
  a('first', 'text', { length: 20 }), a('last', 'text', { length: 20 }), a('title', 'text', { length: 10 }), a('full', 'text', { length: 30 }),
  a('qty', 'int'), a('price', 'decimal', { precision: 10, scale: 2 }), a('since', 'date'), a('vip', 'bool'), a('country', 'text', { length: 2 }),
];
const def = (then: RuleAction[], when: Condition | null = null, x: Partial<RuleDefinition> = {}): RuleDefinition =>
  ({ when, then, else: [], severity: 'error', ...x });
const rule = (name: string, d: RuleDefinition, x: Partial<BusinessRuleDto> = {}): BusinessRuleDto =>
  ({ id: `id-${name}`, name, description: null, enabled: true, priority: 1, definition: d, updatedBy: 'a', updatedAt: '', ...x });
const row = (values: Record<string, unknown> = {}, code = 'C1', name: string | null = 'Name'): RuleRow => ({ code, name, values });
const run = (c: Condition | null, values: Record<string, unknown>) => {
  const r = evaluateRules([rule('r', def([{ kind: 'invalid', field: 'code' }], c))], row(values), attrs, 'save');
  return r.errors.length === 1; // true = condition held
};

describe('conditions', () => {
  test('eq on text is case-insensitive, also on code and name', () => {
    expect(run({ field: 'country', op: 'eq', to: { value: 'DE' } }, { country: 'de' })).toBe(true);
    expect(run({ field: 'country', op: 'ne', to: { value: 'DE' } }, { country: 'de' })).toBe(false);
    expect(run({ field: 'code', op: 'eq', to: { value: 'c1' } }, {})).toBe(true);
    expect(run({ field: 'name', op: 'eq', to: { value: 'NAME' } }, {})).toBe(true);
  });
  test('gt/lt on int, decimal and date compare by value', () => {
    expect(run({ field: 'qty', op: 'gt', to: { value: 9 } }, { qty: 10 })).toBe(true);
    expect(run({ field: 'qty', op: 'gt', to: { value: 10 } }, { qty: 10 })).toBe(false);
    expect(run({ field: 'price', op: 'gt', to: { value: '9.5' } }, { price: '10.00' })).toBe(true);
    expect(run({ field: 'price', op: 'le', to: { value: 10 } }, { price: '10.00' })).toBe(true);
    expect(run({ field: 'since', op: 'lt', to: { value: '2024-02-01' } }, { since: '2024-01-31' })).toBe(true);
    expect(run({ field: 'since', op: 'ge', to: { value: '2024-02-01' } }, { since: '2024-01-31' })).toBe(false);
  });
  test('between is inclusive', () => {
    const c: Condition = { field: 'qty', op: 'between', from: { value: 1 }, to: { value: 5 } };
    expect([0, 1, 5, 6].map((q) => run(c, { qty: q }))).toEqual([false, true, true, false]);
  });
  test('blank and notBlank treat empty string and null as blank', () => {
    expect([null, '', 'x'].map((v) => run({ field: 'first', op: 'blank' }, { first: v }))).toEqual([true, true, false]);
    expect([null, '', 'x'].map((v) => run({ field: 'first', op: 'notBlank' }, { first: v }))).toEqual([false, false, true]);
  });
  test('contains, startsWith, endsWith ignore case; matches is a regex', () => {
    const v = { first: 'Anna Lee' };
    expect(run({ field: 'first', op: 'contains', to: { value: 'NA L' } }, v)).toBe(true);
    expect(run({ field: 'first', op: 'startsWith', to: { value: 'anna' } }, v)).toBe(true);
    expect(run({ field: 'first', op: 'endsWith', to: { value: 'LEE' } }, v)).toBe(true);
    expect(run({ field: 'first', op: 'endsWith', to: { value: 'Anna' } }, v)).toBe(false);
    expect(run({ field: 'first', op: 'matches', pattern: '^A\\w+ L' }, v)).toBe(true);
    expect(run({ field: 'first', op: 'matches', pattern: '^\\d' }, v)).toBe(false);
  });
  test('a field operand reads another field', () => {
    expect(run({ field: 'first', op: 'eq', to: { field: 'last' } }, { first: 'a', last: 'A' })).toBe(true);
  });
  test('all, any, not nest', () => {
    const t: Condition = { field: 'vip', op: 'eq', to: { value: true } };
    const f: Condition = { field: 'vip', op: 'eq', to: { value: false } };
    const v = { vip: true };
    expect(run({ all: [t, { not: f }] }, v)).toBe(true);
    expect(run({ all: [t, f] }, v)).toBe(false);
    expect(run({ any: [f, { all: [t, t] }] }, v)).toBe(true);
    expect(run({ not: { any: [t] } }, v)).toBe(false);
  });
});

describe('actions', () => {
  const one = (action: RuleAction, values: Record<string, unknown>, x: Partial<RuleDefinition> = {}) =>
    evaluateRules([rule('R', def([action], null, x))], row(values), attrs, 'save');

  test('required', () => {
    expect(one({ kind: 'required', field: 'first' }, { first: '' }).errors).toHaveLength(1);
    expect(one({ kind: 'required', field: 'first' }, { first: 'x' }).errors).toHaveLength(0);
  });
  test('invalid always fails', () => {
    const r = one({ kind: 'invalid', field: 'first' }, {});
    expect(r.errors[0]).toMatchObject({ ruleId: 'id-R', ruleName: 'R', field: 'first', template: '{field} is not valid', params: { field: 'first', rule: 'R' } });
  });
  test('compare', () => {
    expect(one({ kind: 'compare', field: 'qty', op: 'ge', to: { value: 5 } }, { qty: 4 }).errors).toHaveLength(1);
    expect(one({ kind: 'compare', field: 'qty', op: 'ge', to: { value: 5 } }, { qty: 5 }).errors).toHaveLength(0);
  });
  test('length min and max', () => {
    const act: RuleAction = { kind: 'length', field: 'first', min: 2, max: 4 };
    expect([ 'a', 'ab', 'abcd', 'abcde' ].map((s) => one(act, { first: s }).errors.length)).toEqual([1, 0, 0, 1]);
  });
  test('pattern', () => {
    const act: RuleAction = { kind: 'pattern', field: 'country', pattern: '^[A-Z]{2}$' };
    expect(one(act, { country: 'DE' }).errors).toHaveLength(0);
    expect(one(act, { country: '1x' }).errors).toHaveLength(1);
  });
  test('default fills an empty field, leaves a filled one, refills a cleared one', () => {
    const act: RuleAction = { kind: 'default', field: 'country', to: { value: 'DE' } };
    expect(one(act, {}).row.values.country).toBe('DE');
    expect(one(act, { country: '' }).row.values.country).toBe('DE');
    expect(one(act, { country: null }).row.values.country).toBe('DE');
    expect(one(act, { country: 'FR' }).row.values.country).toBe('FR');
  });
  test('derive copies one part and joins several without separator; literals allowed', () => {
    const r = one({ kind: 'derive', field: 'full', parts: [{ field: 'title' }, { field: 'first' }, { field: 'last' }] }, { title: 'Mr', first: 'Ann', last: 'Lee' });
    expect(r.row.values.full).toBe('MrAnnLee');
    expect(one({ kind: 'derive', field: 'full', parts: [{ field: 'first' }] }, { first: 'Ann' }).row.values.full).toBe('Ann');
    expect(one({ kind: 'derive', field: 'full', parts: [{ field: 'first' }, { value: '-' }, { field: 'last' }] }, { first: 'A', last: 'B' }).row.values.full).toBe('A-B');
    expect(one({ kind: 'derive', field: 'name', parts: [{ field: 'last' }] }, { last: 'Lee' }).row.name).toBe('Lee');
  });
  test('the input row is not mutated', () => {
    const input = row({});
    evaluateRules([rule('R', def([{ kind: 'default', field: 'country', to: { value: 'DE' } }]))], input, attrs, 'save');
    expect(input.values).toEqual({});
  });
});

describe('branches, order, severity', () => {
  test('else runs when false; when null always runs then', () => {
    const d = def([{ kind: 'invalid', field: 'first' }], { field: 'vip', op: 'eq', to: { value: true } }, { else: [{ kind: 'invalid', field: 'last' }] });
    expect(evaluateRules([rule('R', d)], row({ vip: false }), attrs, 'save').errors.map((e) => e.field)).toEqual(['last']);
    expect(evaluateRules([rule('R', d)], row({ vip: true }), attrs, 'save').errors.map((e) => e.field)).toEqual(['first']);
    expect(evaluateRules([rule('R', def([{ kind: 'invalid', field: 'first' }], null))], row(), attrs, 'save').errors).toHaveLength(1);
  });
  test('priority then name; a derive is seen by a later rule', () => {
    const derive = rule('Z derive', def([{ kind: 'derive', field: 'full', parts: [{ field: 'first' }] }]), { priority: 1 });
    const check = rule('A check', def([{ kind: 'compare', field: 'full', op: 'eq', to: { value: 'Ann' } }]), { priority: 2 });
    expect(evaluateRules([check, derive], row({ first: 'Ann' }), attrs, 'save').errors).toHaveLength(0);
    expect(evaluateRules([derive, check], row({ first: 'Bob' }), attrs, 'save').errors).toHaveLength(1);
    const x = rule('b', def([{ kind: 'invalid', field: 'first' }]));
    const y = rule('a', def([{ kind: 'invalid', field: 'last' }]));
    expect(evaluateRules([x, y], row(), attrs, 'save').errors.map((e) => e.ruleName)).toEqual(['a', 'b']);
  });
  test('severity splits errors and warnings; disabled rules are ignored', () => {
    const w = rule('W', def([{ kind: 'invalid', field: 'first' }], null, { severity: 'warning' }));
    const e = rule('E', def([{ kind: 'invalid', field: 'last' }]));
    const off = rule('Off', def([{ kind: 'invalid', field: 'title' }]), { enabled: false });
    const r = evaluateRules([w, e, off], row(), attrs, 'save');
    expect(r.errors.map((i) => i.ruleName)).toEqual(['E']);
    expect(r.warnings.map((i) => i.ruleName)).toEqual(['W']);
  });
  test('message replaces the generated template and carries no params; otherwise the template names the field', () => {
    const r = evaluateRules([rule('R', def([{ kind: 'required', field: 'first' }], null, { message: 'Ask finance' }))], row(), attrs, 'save');
    expect(r.errors[0]).toMatchObject({ template: 'Ask finance', params: {} });
    expect(evaluateRules([rule('R', def([{ kind: 'required', field: 'first' }]))], row(), attrs, 'save').errors[0].template).toBe('{field} is required');
  });
});

describe('derived values that do not fit', () => {
  test('too long for the target: error names the rule, nothing truncated', () => {
    const r = evaluateRules([rule('Join', def([{ kind: 'derive', field: 'title', parts: [{ field: 'first' }, { field: 'last' }] }]))], row({ first: 'AAAAAA', last: 'BBBBBB' }), attrs, 'save');
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ ruleName: 'Join', field: 'title', params: { rule: 'Join', field: 'title' } });
    expect(r.row.values.title).toBeUndefined();
  });
  test('text into a number is an error', () => {
    const r = evaluateRules([rule('Bad', def([{ kind: 'derive', field: 'qty', parts: [{ value: 'abc' }] }]))], row({ qty: 3 }), attrs, 'save');
    expect(r.errors).toHaveLength(1);
    expect(r.row.values.qty).toBe(3);
  });
  test('an empty value into a mandatory field is an error even at warning severity, and the value stays', () => {
    const must = [...attrs, a('code2', 'text', { length: 10, mandatory: true })];
    const r = evaluateRules([rule('Blank', def([{ kind: 'derive', field: 'code2', parts: [{ field: 'last' }] }], null, { severity: 'warning', message: 'custom' }))],
      row({ code2: 'K1' }), must, 'save');
    expect(r.errors).toEqual([expect.objectContaining({ field: 'code2', template: 'The rule {rule} could not set {field}: the value is empty', params: { field: 'code2', rule: 'Blank' } })]);
    expect(r.warnings).toEqual([]);
    expect(r.row.values.code2).toBe('K1');
  });
});

describe('audit mode', () => {
  test('a differing derive is an issue and the row stays', () => {
    const d = rule('D', def([{ kind: 'derive', field: 'full', parts: [{ field: 'first' }] }], null, { severity: 'warning' }));
    const input = row({ first: 'Ann', full: 'Other' });
    const r = evaluateRules([d], input, attrs, 'audit');
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({ field: 'full', template: "{field} would change to the rule's value" });
    expect(r.row.values.full).toBe('Other');
    expect(evaluateRules([d], row({ first: 'Ann', full: 'Ann' }), attrs, 'audit').warnings).toHaveLength(0);
  });
  test('an empty field with a default is an issue by severity', () => {
    const d = rule('D', def([{ kind: 'default', field: 'country', to: { value: 'DE' } }]));
    const r = evaluateRules([d], row(), attrs, 'audit');
    expect(r.errors).toHaveLength(1);
    expect(r.row.values.country).toBeUndefined();
  });
});

describe('checkDefinition', () => {
  const bad = (d: unknown) => checkDefinition(d, attrs).length > 0;
  const base = (x: Record<string, unknown> = {}) => ({ ...def([{ kind: 'required', field: 'first' }]), ...x });
  test('a valid definition has no errors', () => {
    expect(checkDefinition(def([{ kind: 'derive', field: 'full', parts: [{ field: 'first' }, { value: ' ' }] }], { field: 'qty', op: 'gt', to: { value: 1 } }), attrs)).toEqual([]);
  });
  test('rejects', () => {
    expect(bad(null)).toBe(true);
    expect(bad(base({ then: [{ kind: 'required', field: 'nope' }] }))).toBe(true);
    expect(bad(base({ when: { field: 'nope', op: 'blank' } }))).toBe(true);
    expect(bad(base({ when: { field: 'vip', op: 'gt', to: { value: true } } }))).toBe(true);
    expect(bad(base({ when: { field: 'qty', op: 'contains', to: { value: '1' } } }))).toBe(true);
    expect(bad(base({ when: { field: 'first', op: 'matches', pattern: 'a'.repeat(201) } }))).toBe(true);
    expect(bad(base({ when: { field: 'first', op: 'matches', pattern: '(' } }))).toBe(true);
    expect(bad(base({ then: [] }))).toBe(true);
    expect(bad(base({ then: [{ kind: 'derive', field: 'code', parts: [{ field: 'first' }] }] }))).toBe(true);
    expect(bad(base({ then: [{ kind: 'default', field: 'code', to: { value: 'x' } }] }))).toBe(true);
    expect(bad(base({ then: [{ kind: 'default', field: 'qty', to: { value: 'abc' } }] }))).toBe(true);
    expect(bad(base({ severity: 'fatal' }))).toBe(true);
    expect(bad(base({ then: [{ kind: 'pattern', field: 'first', pattern: '(' }] }))).toBe(true);
  });
  test('a retired attribute (not in the active list) is unknown', () => {
    expect(checkDefinition(base({ then: [{ kind: 'required', field: 'first' }] }), attrs.filter((x) => x.code !== 'first'))).not.toEqual([]);
  });
});

describe('maskIssues, issuesJson, statusOf, rulesUsing', () => {
  const issue = (field: string | null, n = 1) => ({ ruleId: 'r', ruleName: 'Rule', field, template: 'x'.repeat(n), params: {} });
  test('maskIssues hides unreadable fields', () => {
    const out = maskIssues([issue('salary'), issue('first')], (f) => f !== 'salary');
    expect(out[0]).toEqual({ ruleId: null, ruleName: null, field: null, template: "An issue on a field you can't see", params: {} });
    expect(out[1].field).toBe('first');
  });
  test('issuesJson caps at 4000 with a truncated marker; empty is null', () => {
    expect(issuesJson([])).toBeNull();
    const s = issuesJson(Array.from({ length: 200 }, () => issue('first', 100)))!;
    expect(s.length).toBeLessThanOrEqual(4000);
    const arr = JSON.parse(s);
    expect(arr[arr.length - 1]).toEqual({ truncated: 200 - (arr.length - 1) });
    expect(arr[arr.length - 1].truncated).toBeGreaterThan(0);
    expect(issuesJson([issue('first')])).not.toContain('truncated');
  });
  test('a stored truncated marker reads as a "{n} more issues" issue, which masking keeps', () => {
    const s = issuesJson(Array.from({ length: 200 }, () => issue('first', 100)))!;
    const n = JSON.parse(s).at(-1).truncated as number;
    const m = toMember({ attributes: [] } as never, { id: 'i', code: 'C1', name: null, status: 'active', version: 1, modifiedAt: '', validationStatus: 'warnings', validationIssues: s });
    const marker = { ruleId: null, ruleName: null, field: null, template: '{n} more issues', params: { n: String(n) } };
    expect(m.validationIssues.at(-1)).toEqual(marker);
    expect(m.validationIssues.slice(0, -1).every((i) => i.field === 'first')).toBe(true);
    expect(maskIssues(m.validationIssues, () => false).at(-1)).toEqual(marker);
  });
  test('statusOf', () => {
    expect(statusOf([])).toBe('valid');
    expect(statusOf([issue('first')])).toBe('warnings');
  });
  test('rulesUsing lists enabled rules naming the attribute anywhere', () => {
    const rs = [
      rule('InWhen', def([{ kind: 'required', field: 'first' }], { field: 'qty', op: 'gt', to: { field: 'price' } })),
      rule('InThen', def([{ kind: 'derive', field: 'full', parts: [{ field: 'last' }] }])),
      rule('Off', def([{ kind: 'required', field: 'price' }]), { enabled: false }),
    ];
    expect(rulesUsing(rs, 'price')).toEqual(['InWhen']);
    expect(rulesUsing(rs, 'last')).toEqual(['InThen']);
    expect(rulesUsing(rs, 'vip')).toEqual([]);
  });
});

describe('patterns out of time', () => {
  const timeout: Matcher = () => null;
  test('a pattern out of time is an error of its rule, also under not and for a warning rule with its own message', () => {
    const not: Condition = { not: { field: 'title', op: 'matches', pattern: 'x' } };
    for (const d of [
      def([{ kind: 'invalid', field: 'code' }], not, { severity: 'warning', message: 'own' }),
      def([{ kind: 'pattern', field: 'title', pattern: 'x' }], null, { severity: 'warning', message: 'own' }),
    ]) {
      const r = evaluateRules([rule('r', d)], row({ title: 'T' }), attrs, 'save', timeout);
      expect(r.warnings).toEqual([]);
      expect(r.errors).toMatchObject([{ ruleName: 'r', field: 'title', params: { field: 'title', rule: 'r' },
        template: 'The rule {rule} took too long to check {field}; ask an administrator to simplify its pattern' }]);
    }
  });
  test('rows checked against the same rules share the limit', () => {
    const rules = ['$', 'b$', 'c$', 'd$'].map((end) => rule(`r${end}`, def([{ kind: 'pattern', field: 'title', pattern: `^(a+)+${end}` }])));
    const t = performance.now();
    for (let i = 0; i < 500; i++) expect(evaluateRules(rules, row({ title: 'a'.repeat(40) + '!' }), attrs, 'save').errors).toHaveLength(4);
    expect(performance.now() - t).toBeLessThan(4000);
  }, 10_000);
});
