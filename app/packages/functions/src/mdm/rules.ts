// Business rules: one pure evaluator over JSON rule definitions (no SQL, no I/O). Called on the full next row of
// every create and update, and by "validate all" in audit mode.
import type { AttributeDto, BusinessRuleDto, Condition, FieldError, Operand, RuleAction, ValidationIssue, ValidationStatus } from '@rayfin-app/shared';
import type { FieldDef } from '../query.js';
import { toField } from './catalog.js';
import { compilePattern, patternMatcher, type Matcher } from './pattern.js';
import { coerce } from './validate.js';

export type RuleRow = { code: string; name: string | null; values: Record<string, unknown> };

const CODE_FIELD: FieldDef = { code: 'code', type: 'text', length: 100, mandatory: true };
const NAME_FIELD: FieldDef = { code: 'name', type: 'text', length: 200, mandatory: false };
const CMP = ['eq', 'ne', 'gt', 'ge', 'lt', 'le'];
const MAX_REGEX = 200;
const MAX_DEPTH = 10;

const fieldsOf = (attrs: AttributeDto[]) => {
  const m = new Map<string, FieldDef>([['code', CODE_FIELD], ['name', NAME_FIELD]]);
  for (const a of attrs) m.set(a.code.toLowerCase(), toField(a));
  return (code: string) => m.get(String(code).toLowerCase());
};
const isText = (f: FieldDef) => f.type === 'text' || f.type === 'reference';
const blank = (v: unknown) => v === null || v === undefined || v === '';
// One matcher (and its time limit) per rules array, i.e. per loaded entity; a Function that loads it more than once
// in a call (bulk approve) passes its own matcher instead.
const matchers = new WeakMap<BusinessRuleDto[], Matcher>();
const matcherFor = (rules: BusinessRuleDto[]) => matchers.get(rules) ?? matchers.set(rules, patternMatcher()).get(rules)!;
class PatternTimeout { constructor(readonly field: string) {} }

/** -1/0/1 comparing two coerced values of `f`'s type; null when they can't be compared. */
function cmp(f: FieldDef, a: unknown, b: unknown): number | null {
  const sign = (x: number, y: number) => (Number.isNaN(x) || Number.isNaN(y) ? null : x < y ? -1 : x > y ? 1 : 0);
  switch (f.type) {
    case 'int': case 'decimal': return sign(Number(a), Number(b));
    case 'date': return sign(Date.parse(String(a)), Date.parse(String(b)));
    case 'bool': return a === b ? 0 : null;
    default: { const x = String(a).toLowerCase(), y = String(b).toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
  }
}

/** The value an operand denotes, typed as `f` (text is not length-checked when only compared); undefined when it does not fit. */
type Ctx = { get: (code: string) => unknown; field: (code: string) => FieldDef | undefined; matches: Matcher };
function matchField(ctx: Ctx, f: FieldDef, pattern: string, v: unknown): boolean {
  const hit = ctx.matches(pattern, String(v));
  if (hit === null) throw new PatternTimeout(f.code);
  return hit;
}
function operand(ctx: Ctx, f: FieldDef, o: Operand): unknown {
  const raw = 'field' in o ? ctx.get(o.field) : o.value;
  if (blank(raw)) return null;
  const c = coerce(isText(f) ? { ...f, length: null, type: 'text' } : f, raw);
  return c.ok ? c.value : undefined;
}

function test(ctx: Ctx, c: Condition): boolean {
  if ('all' in c) return c.all.every((x) => test(ctx, x));
  if ('any' in c) return c.any.some((x) => test(ctx, x));
  if ('not' in c) return !test(ctx, c.not);
  const f = ctx.field(c.field);
  const v = ctx.get(c.field);
  if (c.op === 'blank') return blank(v);
  if (c.op === 'notBlank') return !blank(v);
  if (!f) return false;
  if (c.op === 'matches') return !blank(v) && matchField(ctx, f, c.pattern, v);
  const cur = blank(v) ? null : coerce({ ...f, length: null }, v);
  const x = cur && cur.ok ? cur.value : null;
  if (c.op === 'between') {
    const lo = operand(ctx, f, c.from), hi = operand(ctx, f, c.to);
    if (x === null || lo == null || hi == null) return false;
    const a = cmp(f, x, lo), b = cmp(f, x, hi);
    return a !== null && b !== null && a >= 0 && b <= 0;
  }
  if (!('to' in c)) return false;
  const to = operand(ctx, f, c.to);
  if (to === undefined) return false;
  if (c.op === 'contains' || c.op === 'startsWith' || c.op === 'endsWith') {
    if (x === null || to === null) return false;
    const s = String(x).toLowerCase(), t = String(to).toLowerCase();
    return c.op === 'contains' ? s.includes(t) : c.op === 'startsWith' ? s.startsWith(t) : s.endsWith(t);
  }
  if (x === null || to === null) return c.op === 'eq' ? x === to : c.op === 'ne' ? x !== to : false;
  const r = cmp(f, x, to);
  if (r === null) return c.op === 'ne';
  return c.op === 'eq' ? r === 0 : c.op === 'ne' ? r !== 0 : c.op === 'gt' ? r > 0 : c.op === 'ge' ? r >= 0 : c.op === 'lt' ? r < 0 : r <= 0;
}

const OP_TEXT: Record<string, string> = { eq: 'equal to', ne: 'different from', gt: 'greater than', ge: 'at least', lt: 'less than', le: 'at most' };

export function evaluateRules(rules: BusinessRuleDto[], row: RuleRow, attrs: AttributeDto[], mode: 'save' | 'audit', matches: Matcher = matcherFor(rules)): { row: RuleRow; errors: ValidationIssue[]; warnings: ValidationIssue[] } {
  const field = fieldsOf(attrs);
  const work: RuleRow = { code: row.code, name: row.name, values: { ...row.values } };
  const get = (c: string) => { const k = c.toLowerCase(); return k === 'code' ? work.code : k === 'name' ? work.name : work.values[field(c)?.code ?? c]; };
  const set = (f: FieldDef, v: unknown) => { if (f.code === 'name') work.name = v as string | null; else work.values[f.code] = v; };
  const ctx: Ctx = { get, field, matches };
  const errors: ValidationIssue[] = [], warnings: ValidationIssue[] = [];

  const ordered = rules.filter((r) => r.enabled).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  for (const r of ordered) {
    const d = r.definition;
    const issue = (f: string, template: string, params: Record<string, string> = {}, forceError = false) => {
      const i: ValidationIssue = d.message && !forceError ? { ruleId: r.id, ruleName: r.name, field: f, template: d.message, params: {} }
        : { ruleId: r.id, ruleName: r.name, field: f, template, params: { field: f, rule: r.name, ...params } };
      (forceError || d.severity === 'error' ? errors : warnings).push(i);
    };
    const fail = (a: RuleAction, template: string) => issue(field(a.field)?.code ?? a.field, template);
    try {
      const hit = d.when === null || test(ctx, d.when);
      for (const a of hit ? d.then : d.else) {
        const f = field(a.field);
        if (!f) continue;
        const v = get(a.field);
        switch (a.kind) {
          case 'required': if (blank(v)) fail(a, '{field} is required'); break;
          case 'invalid': fail(a, '{field} is not valid'); break;
          case 'compare': {
            // a blank value passes: `required` is the action for that
            if (blank(v)) break;
            const synthetic: Condition = { field: a.field, op: a.op, to: a.to };
            if (!test(ctx, synthetic)) fail(a, `{field} must be ${OP_TEXT[a.op]} the required value`);
            break;
          }
          case 'length': {
            if (blank(v)) break;
            const n = String(v).length;
            if (a.min !== undefined && n < a.min) fail(a, '{field} is too short');
            else if (a.max !== undefined && n > a.max) fail(a, '{field} is too long');
            break;
          }
          case 'pattern': if (!blank(v) && !matchField(ctx, f, a.pattern, v)) fail(a, '{field} has the wrong format'); break;
          case 'default': case 'derive': {
            if (a.kind === 'default' && !blank(v)) break;
            const raw = a.kind === 'default' ? ('field' in a.to ? get(a.to.field) : a.to.value)
              : a.parts.length === 1 ? ('field' in a.parts[0] ? get(a.parts[0].field) : a.parts[0].value)
              : a.parts.map((p) => { const x = 'field' in p ? get(p.field) : p.value; return x === null || x === undefined ? '' : String(x); }).join('');
            const c = blank(raw) ? { ok: true as const, value: null } : coerce(f, raw);
            if (!c.ok) { issue(f.code, "The rule {rule} could not set {field}: the value doesn't fit", {}, true); break; }
            if (c.value === null && f.mandatory) { issue(f.code, 'The rule {rule} could not set {field}: the value is empty', {}, true); break; }
            const cur = blank(v) ? null : v;
            if (mode === 'audit') {
              const same = c.value === null || cur === null ? c.value === cur : f.type === 'int' || f.type === 'decimal' ? Number(c.value) === Number(cur) : c.value === cur;
              if (!same) issue(f.code, "{field} would change to the rule's value");
            }
            set(f, c.value);
            break;
          }
        }
      }
    } catch (e) {
      if (!(e instanceof PatternTimeout)) throw e;
      issue(e.field, 'The rule {rule} took too long to check {field}; ask an administrator to simplify its pattern', {}, true);
    }
  }
  return { row: mode === 'save' ? work : row, errors, warnings };
}

// --- Saving a rule

const bad = (field: string | null, message: string): FieldError => ({ field, code: 'invalid', message });
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export function checkDefinition(def: unknown, attrs: AttributeDto[]): FieldError[] {
  const errors: FieldError[] = [];
  const field = fieldsOf(attrs);
  const need = (code: unknown): FieldDef | null => {
    const f = typeof code === 'string' ? field(code) : undefined;
    if (!f) errors.push(bad(typeof code === 'string' ? code : null, `Unknown or retired field ${JSON.stringify(code)}`));
    return f ?? null;
  };
  const pattern = (p: unknown, f: FieldDef | null): void => {
    if (typeof p !== 'string' || p.length === 0 || p.length > MAX_REGEX) return void errors.push(bad(f?.code ?? null, `A pattern needs 1 to ${MAX_REGEX} characters`));
    try { compilePattern(p); } catch { errors.push(bad(f?.code ?? null, 'The pattern is not a valid regular expression')); }
    if (f && !isText(f)) errors.push(bad(f.code, 'Patterns apply to text fields'));
  };
  // A literal or field operand that fits the type of `f`.
  const operandOk = (o: unknown, f: FieldDef | null): void => {
    if (!isObj(o)) return void errors.push(bad(f?.code ?? null, 'Expected a value or a field'));
    if ('field' in o) { need(o.field); return; }
    if (!('value' in o) || !(o.value === null || ['string', 'number', 'boolean'].includes(typeof o.value))) return void errors.push(bad(f?.code ?? null, 'Expected a value or a field'));
    if (f && o.value !== null && !coerce(isText(f) ? { ...f, length: null, type: 'text' } : f, o.value).ok) errors.push(bad(f.code, `The value does not fit ${f.code}`));
  };
  const cond = (c: unknown, depth: number): void => {
    if (!isObj(c) || depth > MAX_DEPTH) return void errors.push(bad(null, 'Not a valid condition'));
    for (const k of ['all', 'any'] as const) {
      if (!(k in c)) continue;
      const list = c[k];
      if (Array.isArray(list) && list.length) list.forEach((x) => cond(x, depth + 1));
      else errors.push(bad(null, `'${k}' needs at least one condition`));
      return;
    }
    if ('not' in c) return cond(c.not, depth + 1);
    const f = need(c.field);
    const op = c.op as string;
    if (op === 'blank' || op === 'notBlank') return;
    if (op === 'matches') return void pattern(c.pattern, f);
    if (op === 'contains' || op === 'startsWith' || op === 'endsWith') { if (f && !isText(f)) errors.push(bad(f.code, `${op} applies to text fields`)); return void operandOk(c.to, f); }
    if (op === 'between') { if (f && f.type === 'bool') errors.push(bad(f.code, 'between does not apply to true/false fields')); operandOk(c.from, f); return void operandOk(c.to, f); }
    if (!CMP.includes(op)) return void errors.push(bad(f?.code ?? null, `Unknown comparison ${JSON.stringify(op)}`));
    if (f && f.type === 'bool' && op !== 'eq' && op !== 'ne') errors.push(bad(f.code, `${op} does not apply to true/false fields`));
    operandOk(c.to, f);
  };
  const action = (a: unknown): void => {
    if (!isObj(a)) return void errors.push(bad(null, 'Not a valid action'));
    const f = need(a.field);
    switch (a.kind) {
      case 'required': case 'invalid': return;
      case 'compare':
        if (!CMP.includes(a.op as string)) errors.push(bad(f?.code ?? null, `Unknown comparison ${JSON.stringify(a.op)}`));
        else if (f && f.type === 'bool' && a.op !== 'eq' && a.op !== 'ne') errors.push(bad(f.code, `${String(a.op)} does not apply to true/false fields`));
        return void operandOk(a.to, f);
      case 'length': {
        if (f && !isText(f)) errors.push(bad(f.code, 'Length applies to text fields'));
        const n = (x: unknown) => x === undefined || (typeof x === 'number' && Number.isInteger(x) && x >= 0);
        if (!n(a.min) || !n(a.max) || (a.min === undefined && a.max === undefined)) errors.push(bad(f?.code ?? null, 'Give a minimum and/or a maximum length (whole numbers, 0 or more)'));
        else if (a.min !== undefined && a.max !== undefined && (a.min as number) > (a.max as number)) errors.push(bad(f?.code ?? null, 'The minimum length is above the maximum'));
        return;
      }
      case 'pattern': return void pattern(a.pattern, f);
      case 'default': case 'derive': {
        if (f?.code === 'code') errors.push(bad('code', `A rule cannot ${String(a.kind)} the code`));
        if (a.kind === 'default') return void operandOk(a.to, f);
        const parts = a.parts;
        if (!Array.isArray(parts) || parts.length === 0) return void errors.push(bad(f?.code ?? null, 'derive needs at least one part'));
        // a single literal is typed like the target; several are joined as text, which is checked when the rule runs
        return parts.forEach((p) => operandOk(p, parts.length === 1 ? f : { ...(f ?? CODE_FIELD), type: 'text', length: null }));
      }
      default: errors.push(bad(f?.code ?? null, `Unknown action ${JSON.stringify(a.kind)}`));
    }
  };

  if (!isObj(def)) return [bad(null, 'A rule needs a definition')];
  if (def.when !== null) cond(def.when, 0);
  if (!Array.isArray(def.then) || def.then.length === 0) errors.push(bad(null, 'A rule needs at least one action under "then"'));
  else def.then.forEach(action);
  if (!Array.isArray(def.else)) errors.push(bad(null, '"else" must be a list'));
  else def.else.forEach(action);
  if (def.severity !== 'error' && def.severity !== 'warning') errors.push(bad(null, 'Severity is error or warning'));
  if (def.message !== undefined && (typeof def.message !== 'string' || def.message.length > 500)) errors.push(bad(null, 'The message is text of at most 500 characters'));
  return errors;
}

// --- Stored and shown issues

const HIDDEN = "An issue on a field you can't see";
export function maskIssues(issues: ValidationIssue[], readable: (field: string) => boolean): ValidationIssue[] {
  return issues.map((i) => (i.field === null || readable(i.field) ? i : { ruleId: null, ruleName: null, field: null, template: HIDDEN, params: {} }));
}

const LIMIT = 4000;
/** JSON for the `validationIssues` column: null when empty; over 4000 characters, the first issues that fit plus `{ "truncated": n }`. */
export function issuesJson(issues: ValidationIssue[]): string | null {
  if (issues.length === 0) return null;
  const all = JSON.stringify(issues);
  if (all.length <= LIMIT) return all;
  for (let k = issues.length - 1; k >= 0; k--) {
    const s = JSON.stringify([...issues.slice(0, k), { truncated: issues.length - k }]);
    if (s.length <= LIMIT) return s;
  }
  return JSON.stringify([{ truncated: issues.length }]);
}

export const statusOf = (warnings: ValidationIssue[]): ValidationStatus => (warnings.length ? 'warnings' : 'valid');

/** Names of enabled rules that mention the attribute anywhere. */
export function rulesUsing(rules: BusinessRuleDto[], attributeCode: string): string[] {
  const k = attributeCode.toLowerCase();
  const hit = (x: unknown): boolean => Array.isArray(x) ? x.some(hit) : isObj(x) ? Object.entries(x).some(([key, v]) => (key === 'field' && typeof v === 'string' && v.toLowerCase() === k) || hit(v)) : false;
  return rules.filter((r) => r.enabled && hit(r.definition)).map((r) => r.name);
}
