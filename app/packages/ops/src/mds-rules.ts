// E13b: converts MDS business rules into business rules of the configuration package. Pure: no I/O.
// A rule converts whole or not at all, and never into a definition the server's checkDefinition refuses.
import type { Condition, Operand, RuleAction } from '@rayfin-app/shared';
import type { ConfigAttribute, ConfigEntity } from './config.js';
import type { MdsReportItem } from './mds.js';
import { int, list, MIDNIGHT, text, type X } from './mds-xml.js';

export type ConfigRule = NonNullable<ConfigEntity['businessRules']>[number];
/** Keyed by MDS names: entity, then attribute. */
export type RuleEntities = Map<string, { code: string; attributes: Map<string, ConfigAttribute> }>;

type Field = Pick<ConfigAttribute, 'code' | 'dataType' | 'length' | 'precision' | 'scale' | 'reference'>;
type Cmp = Extract<RuleAction, { kind: 'compare' }>['op'];
/** MDS runs all defaults, then all changes, then all checks. `extra` narrows the condition for this action only, so it needs a rule of its own. */
interface Converted { phase: 0 | 1 | 2; actions: RuleAction[]; extra?: Condition[] }
const PHASES = ['defaults', 'changes', 'checks'];

const MAX_NAME = 200, MAX_DESCRIPTION = 1000, MAX_PATTERN = 200, MAX_DEPTH = 10; // as rule-functions.ts and rules.ts check them
const COMPARE: Record<string, Cmp> = {
  IsEqual: 'eq', IsNotEqual: 'ne', IsGreaterThan: 'gt', IsGreaterThanOrEqual: 'ge', IsLessThan: 'lt', IsLessThanOrEqual: 'le',
  MustBeEqual: 'eq', MustBeGreaterThan: 'gt', MustBeGreaterThanOrEqual: 'ge', MustBeLessThan: 'lt', MustBeLessThanOrEqual: 'le',
};
const TEXT_OPS: Record<string, 'contains' | 'startsWith' | 'endsWith'> = { Contains: 'contains', StartsWith: 'startsWith', EndsWith: 'endsWith' };
const NEGATED: Record<string, string> = {
  IsNotBetween: 'IsBetween', NotContains: 'Contains', NotStartsWith: 'StartsWith', NotEndsWith: 'EndsWith', NotContainsPattern: 'ContainsPattern',
};
const BLANK: Operand = { value: null };
const isBlank = (o: Operand) => 'value' in o && o.value === null;
const isText = (f: Field) => f.dataType === 'text' || f.dataType === 'reference';

/** The reason a rule is skipped. */
class Unsupported extends Error {}
const no = (why: string): never => { throw new Unsupported(why); };

function literal(f: Field, raw: string): Operand {
  if (raw === '') return BLANK;
  if (f.dataType === 'decimal') {
    const m = /^-?0*(\d*)(?:\.(\d+))?$/.exec(raw.trim());
    return m && /\d/.test(raw) && (m[2]?.length ?? 0) <= (f.scale ?? 0) && m[1].length <= (f.precision ?? 38) - (f.scale ?? 0) ? { value: raw.trim() } : no(`the value ${raw} does not fit ${f.code}`);
  }
  if (f.dataType === 'date') {
    const d = MIDNIGHT.exec(raw)?.[1] ?? raw;
    const real = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
    return real ? { value: d } : no(`the value ${raw} is not a plain date`);
  }
  return { value: raw };
}

/** How JavaScript reads a .NET pattern: 'other' = with another meaning, 'ascii' = \w and \b know only A to Z, digits and _. */
function dialect(raw: string): 'same' | 'ascii' | 'other' {
  let inClass = false, ascii = false;
  for (let i = 0; i < raw.length; i++) {
    const rest = raw.slice(i);
    if (raw[i] === '\\') {
      if (/^\\[AZzGaepPk1-9]/.test(rest)) return 'other';
      if (/^\\[wW]/.test(rest) || (!inClass && /^\\[bB]/.test(rest))) ascii = true;
      i++;
    } else if (inClass) {
      if (rest.startsWith('-[')) return 'other'; // class subtraction
      if (raw[i] === ']') inClass = false;
    } else if (raw[i] === '[') {
      if (/^\[\^?\]/.test(rest)) return 'other'; // .NET takes this ] as a character
      inClass = true;
    } else if (/^\(\?[a-z-]/i.test(rest)) return 'other'; // inline options; not every Node version knows them
  }
  return ascii ? 'ascii' : 'same';
}

function pattern(raw: string): string {
  if (!raw || raw.length > MAX_PATTERN) no(`a pattern of ${raw.length} characters; 1 to ${MAX_PATTERN} migrate`);
  if (dialect(raw) === 'other') no(`the pattern ${raw} uses .NET syntax`);
  try { new RegExp(raw, 'i'); } catch { no(`the pattern ${raw} is not valid here`); }
  return raw;
}

const depth = (c: Condition): number =>
  'all' in c ? 1 + Math.max(...c.all.map(depth)) : 'any' in c ? 1 + Math.max(...c.any.map(depth)) : 'not' in c ? 1 + depth(c.not) : 0;
const all = (cs: Condition[]): Condition | null => (cs.length === 0 ? null : cs.length === 1 ? cs[0] : { all: cs });

/** Conversion of one rule's parts; `attributes` are those of its entity. */
function converter(entity: string, attributes: Map<string, ConfigAttribute>) {
  const field = (arg: X): Field => {
    const name = text(arg?.AttributeId?.Name);
    const child = arg?.ChildArgument;
    // A reference stores the member code, so <domain attribute>.Code is the attribute itself.
    if (child && (text(child.AttributeId?.Name) !== 'Code' || child.ChildArgument)) no(`it looks up ${name}.${text(child.AttributeId?.Name)} on another entity`);
    if (name === 'Code') return { code: 'code', dataType: 'text', length: 100, precision: null, scale: null, reference: null };
    if (name === 'Name') return { code: 'name', dataType: 'text', length: 200, precision: null, scale: null, reference: null };
    return attributes.get(name) ?? no(`attribute ${entity}.${name} did not migrate`);
  };
  const operand = (f: Field, arg: X): Operand => {
    switch (text(arg?.['@_type']).replace(/^.*:/, '')) {
      case 'BRBlankArgument': return BLANK;
      case 'BRFreeformArgument': return literal(f, text(arg.Value));
      case 'BRAttributeValueArgument': return literal(f, text(arg.AttributeCode) || no('a member value without a code'));
      case 'BRAttributeArgument': case 'BRDomainBasedAttributeArgument': return { field: field(arg).code };
      default: return no('a value is missing or of an unknown kind');
    }
  };
  const argsOf = (item: X) => list(item.PostfixArguments?.anyType);
  const single = (f: Field, item: X) => operand(f, argsOf(item)[0]);
  const filled = (f: Field, item: X, arg: X): Operand => {
    const o = operand(f, arg);
    return isBlank(o) ? no(`${text(item.Operator)} against Blank`) : o;
  };
  const range = (f: Field, item: X): [Operand, Operand] => {
    const args = argsOf(item);
    const at = (name: string, i: number) => filled(f, item, args.find((a) => text(a.PropertyName) === name) ?? args[i]);
    return [at('RangeLow', 0), at('RangeHigh', 1)];
  };
  const textField = (f: Field, item: X) => { if (!isText(f)) no(`${text(item.Operator)} on ${f.code}, which is not text`); };
  let asciiPattern: string | null = null;
  const patternOf = (f: Field, item: X) => {
    textField(f, item);
    const p = pattern(text(argsOf(item)[0]?.Value));
    if (dialect(p) === 'ascii') asciiPattern = p;
    return p;
  };
  /** A value a rule writes: MDS truncates one that is too long, here it would refuse the save. */
  const fits = (f: Field, parts: Operand[]): Operand[] => {
    const n = parts.reduce((s, p) => s + ('value' in p && typeof p.value === 'string' ? p.value.length : 0), 0);
    const max = f.dataType === 'reference' ? 100 : f.length;
    if (isText(f) && max !== null && n > max) no(`it sets a value longer than ${f.code} allows`);
    return parts;
  };
  const target = (f: Field) => { if (f.code === 'code') no('it sets the member code'); };

  const condition = (item: X): Condition => {
    if (text(item.IsCorrupted) === 'true') no('a condition is corrupted');
    const op = text(item.Operator);
    if (NEGATED[op]) return { not: condition({ ...item, Operator: NEGATED[op] }) };
    const f = field(item.PrefixArgument);
    if (op === 'IsBetween') { const [from, to] = range(f, item); return { field: f.code, op: 'between', from, to }; }
    if (op === 'ContainsPattern') return { field: f.code, op: 'matches', pattern: patternOf(f, item) };
    if (TEXT_OPS[op]) { textField(f, item); return { field: f.code, op: TEXT_OPS[op], to: filled(f, item, argsOf(item)[0]) }; }
    if (!op.startsWith('Is') || !COMPARE[op]) return no(`the condition ${op}`);
    const cmp = COMPARE[op], ordering = cmp !== 'eq' && cmp !== 'ne';
    const to = ordering ? filled(f, item, argsOf(item)[0]) : single(f, item);
    return isBlank(to) ? { field: f.code, op: cmp === 'eq' ? 'blank' : 'notBlank' } : { field: f.code, op: cmp, to };
  };
  const tree = (node: X): Condition | null => {
    const parts = [...list(node?.BRConditions?.BRCondition).map(condition),
      ...list(node?.ConditionTreeChildNodes?.BRConditionTreeNode).map(tree).filter((c) => c !== null)];
    if (parts.length === 0) return null;
    const op = text(node.LogicalOperator);
    if (op === 'Not') return { not: all(parts)! };
    if (parts.length === 1) return parts[0];
    return op === 'Or' ? { any: parts } : op === 'And' ? { all: parts } : no(`conditions joined with ${op}`);
  };

  const action = (item: X): Converted => {
    if (text(item.IsCorrupted) === 'true') no('an action is corrupted');
    const op = text(item.Operator);
    const f = field(item.PrefixArgument);
    const check = (...actions: RuleAction[]): Converted => ({ phase: 2, actions });
    const joined = () => fits(f, argsOf(item).length === 1 ? [single(f, item)] : argsOf(item).map((a) => {
      // Joined as text, whatever the type of the target; Blank adds nothing.
      const o = operand({ ...f, dataType: 'text' }, a);
      return isBlank(o) ? { value: '' } : o;
    }));
    switch (op) {
      case 'DefaultsToValue': target(f); return { phase: 0, actions: [{ kind: 'default', field: f.code, to: fits(f, [single(f, item)])[0] }] };
      case 'EqualsValue': target(f); return { phase: 1, actions: [{ kind: 'derive', field: f.code, parts: fits(f, [single(f, item)]) }] };
      case 'DefaultsToConcatenatedValue': case 'EqualsConcatenatedValue': {
        target(f);
        if (!argsOf(item).length) no('a value is missing');
        const actions: RuleAction[] = [{ kind: 'derive', field: f.code, parts: joined() }];
        return op === 'EqualsConcatenatedValue' ? { phase: 1, actions } : { phase: 0, actions, extra: [{ field: f.code, op: 'blank' }] };
      }
      case 'Mandatory': return check({ kind: 'required', field: f.code });
      case 'Invalid': return check({ kind: 'invalid', field: f.code });
      case 'MustBeBetween': {
        const [low, high] = range(f, item);
        return check({ kind: 'compare', field: f.code, op: 'ge', to: low }, { kind: 'compare', field: f.code, op: 'le', to: high });
      }
      case 'MinimumLength': case 'MaximumLength': {
        textField(f, item);
        const n = int(argsOf(item)[0]?.Value) ?? no('the length is not a whole number');
        return check({ kind: 'length', field: f.code, ...(op === 'MinimumLength' ? { min: n } : { max: n }) });
      }
      case 'MustContainPattern': return check({ kind: 'pattern', field: f.code, pattern: patternOf(f, item) });
      case 'AllowableValues': {
        const args = argsOf(item);
        // How MDS stores a list typed into one box is undocumented; guessing would flag valid members.
        if (args.length === 1 && /[,;|\n]/.test(text(args[0].Value))) no(`the value list ${text(args[0].Value)} is one text`);
        const any = args.map((a): Condition => ({ field: f.code, op: 'eq', to: filled(f, item, a) }));
        if (!any.length) no('a value is missing');
        return { phase: 2, extra: [{ field: f.code, op: 'notBlank' }, { not: any.length === 1 ? any[0] : { any } }], actions: [{ kind: 'invalid', field: f.code }] };
      }
      default: {
        if (!op.startsWith('MustBe') || !COMPARE[op]) return no(`the action ${op}`);
        const to = op === 'MustBeEqual' ? single(f, item) : filled(f, item, argsOf(item)[0]);
        return check({ kind: 'compare', field: f.code, op: COMPARE[op], to });
      }
    }
  };
  return { tree, action, asciiPattern: () => asciiPattern };
}

/** Every field a definition names. */
const fieldsOf = (x: unknown): string[] => Array.isArray(x) ? x.flatMap(fieldsOf)
  : x && typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => (k === 'field' && typeof v === 'string' ? [v] : fieldsOf(v))) : [];
const bySequence = (container: X): X[] => list(container?.BRAction).sort((a, b) => (int(a.Sequence) ?? 0) - (int(b.Sequence) ?? 0));

/** The rules of each entity by entity code, in the order MDS runs them. What cannot be expressed goes to `report`. */
export function convertRules(rules: X[], entities: RuleEntities, report: MdsReportItem[]): Map<string, ConfigRule[]> {
  type Draft = { name: string; split: string | null; phase: number; priority: number; rule: Omit<ConfigRule, 'name' | 'priority'> };
  const drafts = new Map<string, Draft[]>();

  for (const r of rules) {
    const name = text(r.Identifier?.Name).trim().slice(0, MAX_NAME) || 'Rule';
    const ename = text(r.Identifier?.EntityId?.Name);
    const object = `business rule ${ename}.${name}`;
    const part = (v: X) => (text(v).trim() === 'None' ? '' : text(v).trim());
    const [ifText, thenText, elseText] = [part(r.RuleConditionText), part(r.RuleActionText), part(r.RuleElseActionText)];
    const mdsText = `MDS: ${ifText ? `If ${ifText} then` : 'Always'} ${thenText}${elseText ? ` else ${elseText}` : ''}`;
    if (text(r.Identifier?.MemberType) !== 'Leaf') {
      report.push({ kind: 'notMigrated', object, detail: `a rule on ${text(r.Identifier?.MemberType)} members. ${mdsText}`, epic: 'E10b' });
      continue;
    }
    const entity = entities.get(ename);
    if (!entity) { report.push({ kind: 'notMigrated', object, detail: `the entity is not in the package. ${mdsText}` }); continue; }

    try {
      const { tree, action, asciiPattern } = converter(ename, entity.attributes);
      const cond = tree(r.BRConditionTree);
      if (cond === null && ifText) no('its condition is missing from the package');
      const thens = bySequence(r.BRActions).map(action);
      const dropped = cond === null && bySequence(r.BRElseActions).length > 0;
      const elses = dropped ? [] : bySequence(r.BRElseActions).map(action);
      if (!thens.length && !elses.length) no('it has no action that can run');

      const out: Draft[] = [];
      const add = (phase: number, when: Condition | null, then: RuleAction[], otherwise: RuleAction[] = []) => {
        if (when && depth(when) > MAX_DEPTH) no(`conditions nested deeper than ${MAX_DEPTH} levels`);
        out.push({ name, split: null, phase, priority: int(r.Priority) ?? 0, rule: {
          description: mdsText.slice(0, MAX_DESCRIPTION).trim(), enabled: text(r.Status) === 'Active',
          definition: { when, then, else: otherwise, severity: 'warning' },
        } });
      };
      const not = cond && ('not' in cond ? cond.not : { not: cond });
      for (const phase of [0, 1, 2]) {
        const plain = (cs: Converted[]) => cs.filter((c) => c.phase === phase && !c.extra).flatMap((c) => c.actions);
        const [t, e] = [plain(thens), plain(elses)];
        if (t.length) add(phase, cond, t, e); else if (e.length) add(phase, not, e);
        for (const [cs, when] of [[thens, cond], [elses, not]] as const) {
          for (const c of cs) if (c.phase === phase && c.extra) add(phase, all([...(when ? [when] : []), ...c.extra]), c.actions);
        }
      }

      // Each part tests the condition again, on the row as the parts before it left it; MDS decides then or else once per rule.
      const reads = new Set(fieldsOf(cond));
      for (const d of out.slice(0, -1)) {
        const { then, else: otherwise } = d.rule.definition;
        const written = [...then, ...otherwise].find((a) => (a.kind === 'default' || a.kind === 'derive') && reads.has(a.field));
        if (written) no(`it changes ${written.field}, which its own condition reads, and then does more`);
      }

      const changed = (detail: string) => report.push({ kind: 'changed', object, detail });
      if (out.length > 1) {
        for (const d of out) d.split = PHASES[d.phase];
        changed(`split into ${out.length} rules, to keep the MDS order: defaults, then changes, then checks`);
      }
      if (dropped) changed(`the else part is left out: without a condition it never runs. ${mdsText}`);
      if (text(r.Status) !== 'Active') changed(`disabled: its status in MDS is ${text(r.Status) || 'unknown'}`);
      if (asciiPattern() !== null) {
        for (const d of out) d.rule.enabled = false;
        changed(`disabled: in the pattern ${asciiPattern()}, \\w and \\b know only the letters A to Z here; check it before enabling`);
      }
      // Members load first without their self-references, so a rule that writes a value from one would act on an empty value.
      const selfRefs = new Set([...entity.attributes.values()].filter((a) => a.reference?.entityCode === entity.code).map((a) => a.code));
      for (const d of out) {
        const self = d.phase < 2 && fieldsOf(d.rule.definition).find((f) => selfRefs.has(f));
        if (self && d.rule.enabled) {
          d.rule.enabled = false;
          changed(`disabled: it sets a value and uses ${self}, which points at the same entity; enable it after the migration`);
        }
      }
      drafts.set(entity.code, [...(drafts.get(entity.code) ?? []), ...out]);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      report.push({ kind: 'notMigrated', object, detail: `${e.message}. ${mdsText}` });
    }
  }

  const result = new Map<string, ConfigRule[]>();
  for (const [code, ds] of drafts) {
    // Names are unique per entity, ignoring case; rules that stayed whole choose first.
    const taken = new Set<string>();
    const unique = (base: string, suffix: string) => {
      for (let i = 1; ; i++) {
        const end = suffix + (i > 1 ? ` (${i})` : '');
        const n = base.slice(0, MAX_NAME - end.length) + end;
        if (!taken.has(n.toLowerCase())) { taken.add(n.toLowerCase()); return n; }
      }
    };
    const names = new Map<Draft, string>();
    for (const d of [...ds].sort((a, b) => Number(!!a.split) - Number(!!b.split))) names.set(d, unique(d.name, d.split ? ` (${d.split})` : ''));
    ds.sort((a, b) => a.phase - b.phase || a.priority - b.priority || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    result.set(code, ds.map((d, i) => ({ name: names.get(d)!, description: d.rule.description, enabled: d.rule.enabled, priority: (i + 1) * 10, definition: d.rule.definition })));
  }
  return result;
}
