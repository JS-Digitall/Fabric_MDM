import { useEffect, useState, type FormEvent } from 'react';
import type { BusinessRuleDto, Condition, EntityDto, ModelDto, Operand, RuleAction, RuleDefinition } from '@rayfin-app/shared';
import { mdm, type MdmOutput } from '@/lib/mdm';
import { Button, controlClass, Field, FormErrors, formatInt, InlineConfirm, Notice } from '@/ui';
import { fieldLabel, rulesChanged, useAction } from './form';

type Cmp = 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le';
type CondOp = Cmp | 'between' | 'blank' | 'notBlank' | 'contains' | 'startsWith' | 'endsWith' | 'matches';
type Kind = RuleAction['kind'];
/** One operand as the form holds it: a typed value or a field code. */
type Opnd = { from: 'value' | 'field'; text: string };
type CondLine = { field: string; op: CondOp; to: Opnd; lo: Opnd; pattern: string };
type ActLine = { kind: Kind; field: string; op: Cmp; to: Opnd; min: string; max: string; pattern: string; parts: Opnd[] };

const CMP_LABEL: Record<Cmp, string> = { eq: 'equals', ne: 'is not', gt: 'greater than', ge: 'at least', lt: 'less than', le: 'at most' };
const OP_LABEL: Record<CondOp, string> = {
  ...CMP_LABEL, between: 'between', blank: 'is blank', notBlank: 'is not blank', contains: 'contains', startsWith: 'starts with', endsWith: 'ends with', matches: 'matches pattern',
};
const KIND_LABEL: Record<Kind, string> = {
  required: 'Is required', invalid: 'Is not valid', compare: 'Must compare', length: 'Length', pattern: 'Matches pattern', default: 'Default value', derive: 'Set from',
};
const DEFAULT_PRIORITY = 100;
const RULE_FIELDS = ['name', 'description', 'enabled', 'priority'];
const blankOpnd = (): Opnd => ({ from: 'value', text: '' });
const newCond = (): CondLine => ({ field: 'name', op: 'eq', to: blankOpnd(), lo: blankOpnd(), pattern: '' });
const newAct = (): ActLine => ({ kind: 'required', field: 'name', op: 'eq', to: blankOpnd(), min: '', max: '', pattern: '', parts: [blankOpnd()] });
const fromOperand = (o: Operand): Opnd => ('field' in o ? { from: 'field', text: o.field } : { from: 'value', text: o.value === null ? '' : String(o.value) });
const isLeaf = (c: Condition): c is Extract<Condition, { field: string }> => 'field' in c;

function fromCond(c: Extract<Condition, { field: string }>): CondLine {
  const l = newCond();
  return { ...l, field: c.field, op: c.op, ...('to' in c ? { to: fromOperand(c.to) } : {}), ...('from' in c ? { lo: fromOperand(c.from) } : {}), ...('pattern' in c ? { pattern: c.pattern } : {}) };
}
function fromAct(a: RuleAction): ActLine {
  return {
    ...newAct(), kind: a.kind, field: a.field, ...('op' in a ? { op: a.op } : {}), ...('to' in a ? { to: fromOperand(a.to) } : {}),
    ...('pattern' in a ? { pattern: a.pattern } : {}), ...('parts' in a ? { parts: a.parts.map(fromOperand) } : {}),
    ...(a.kind === 'length' ? { min: a.min === undefined ? '' : String(a.min), max: a.max === undefined ? '' : String(a.max) } : {}),
  };
}

/** Admins' editor for an entity's business rules, and "Validate all" over its members. */
export function BusinessRules({ model, entity, onSaved }: { model: ModelDto; entity: EntityDto; onSaved: () => void }) {
  const ref = { modelCode: model.code, entityCode: entity.code };
  const [rules, setRules] = useState<BusinessRuleDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [editing, setEditing] = useState<BusinessRuleDto | 'new' | null>(null);

  useEffect(() => {
    let live = true;
    mdm('listBusinessRules', { modelCode: model.code, entityCode: entity.code }).then(
      (r) => { if (live) { if (r.ok) setRules(r.value); else setLoadError(r.errors.map((e) => e.message).join(' ')); } },
      (e: unknown) => { if (live) setLoadError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [model.code, entity.code, reloads]);
  const done = () => { setEditing(null); setReloads((n) => n + 1); onSaved(); };

  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">Business rules</h4>
      <p className="text-200 text-muted-foreground">Every save runs the enabled rules in priority order. Errors refuse the save; warnings save and are kept on the member.</p>
      {rulesChanged(entity) && <Notice tone="warning">Rules changed since the last validate all</Notice>}
      {loadError && <Notice tone="danger">Rules could not load: {loadError}</Notice>}
      {rules && rules.length > 0 && (
        <ul className="flex flex-col gap-1">
          {rules.map((r) => <RuleLine key={r.id} where={ref} rule={r} onEdit={() => setEditing(r)} onDeleted={done} />)}
        </ul>
      )}
      {editing ? (
        <RuleForm key={editing === 'new' ? 'new' : editing.id} where={ref} entity={entity} rule={editing === 'new' ? undefined : editing} onSaved={done} onCancel={() => setEditing(null)} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setEditing('new')}>Add business rule</Button>
          <ValidateAll where={ref} onDone={onSaved} />
        </div>
      )}
    </div>
  );
}

type Where = { modelCode: string; entityCode: string };

function RuleLine({ where, rule, onEdit, onDeleted }: { where: Where; rule: BusinessRuleDto; onEdit: () => void; onDeleted: () => void }) {
  const { busy, run, otherErrors } = useAction();
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-130 font-semibold">{rule.name}</span>
        <span className="text-200 text-muted-foreground">
          {`${rule.definition.severity === 'error' ? 'Error' : 'Warning'} · ${rule.enabled ? 'Enabled' : 'Disabled'} · Priority ${rule.priority}`}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" aria-label={`Edit ${rule.name}`} onClick={onEdit}>Edit</Button>
          <InlineConfirm label="Delete" question={`Delete rule ${rule.name}?`} confirmLabel="Delete rule" busy={busy}
            onConfirm={() => void run(() => mdm('deleteBusinessRule', { ...where, id: rule.id }), onDeleted)} />
        </div>
      </div>
      <FormErrors errors={otherErrors([])} />
    </li>
  );
}

/** Calls validateMembers until the cursor runs out; the total comes from a one-row member count. */
function ValidateAll({ where, onDone }: { where: Where; onDone: () => void }) {
  const [state, setState] = useState<{ checked: number; warnings: number; errors: number; total?: number; done: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = !!state && !state.done;

  async function go() {
    setError(null);
    let s = { checked: 0, warnings: 0, errors: 0, total: undefined as number | undefined, done: false };
    setState(s);
    try {
      // The total is only for the progress text: without it, progress shows the count alone.
      s = { ...s, total: await mdm('queryMembers', { ...where, filters: [], orderBy: [], pageSize: 1 }).then((p) => p.total, () => undefined) };
      setState(s);
      let next: { after: string; startedAt: string } | null = null;
      do {
        const r: MdmOutput<'validateMembers'> = await mdm('validateMembers', { ...where, ...(next ?? {}) });
        if (!r.ok) { setError(r.errors.map((e) => e.message).join(' ')); setState(null); return; }
        s = { ...s, checked: s.checked + r.value.checked, warnings: s.warnings + r.value.warnings, errors: s.errors + r.value.errors };
        setState(s);
        next = r.value.nextCursor ? { after: r.value.nextCursor, startedAt: r.value.startedAt } : null;
      } while (next);
      setState({ ...s, done: true });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState(null);
    }
  }

  return (
    <>
      <Button variant="secondary" busy={running} onClick={() => void go()}>Validate all</Button>
      <p role="status" className="tabular text-200 text-muted-foreground">
        {state && (state.done
          ? `Validated ${formatInt(state.checked)} ${state.checked === 1 ? 'member' : 'members'}: ${formatInt(state.warnings)} with warnings, ${formatInt(state.errors)} breaking an error rule`
          : `Validated ${formatInt(state.checked)}${state.total === undefined ? '' : ` of ${formatInt(state.total)}`}…`)}
      </p>
      {error && <Notice tone="danger" className="w-full">Validate all stopped: {error}</Notice>}
    </>
  );
}

function RuleForm({ where, entity, rule, onSaved, onCancel }: {
  where: Where; entity: EntityDto; rule?: BusinessRuleDto; onSaved: () => void; onCancel: () => void;
}) {
  const d = rule?.definition;
  const when = d?.when ?? null;
  // The form edits a flat list joined by all/any; anything else (not, nesting) is kept as it is.
  const flat = when === null ? [] : isLeaf(when) ? [when] : 'all' in when ? when.all : 'any' in when ? when.any : null;
  const editable = flat?.every(isLeaf) ?? false;
  const [name, setName] = useState(rule?.name ?? '');
  const [priority, setPriority] = useState(String(rule?.priority ?? DEFAULT_PRIORITY));
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [severity, setSeverity] = useState<RuleDefinition['severity']>(d?.severity ?? 'error');
  const [message, setMessage] = useState(d?.message ?? '');
  const [join, setJoin] = useState<'all' | 'any'>(when && 'any' in when ? 'any' : 'all');
  const [conds, setConds] = useState<CondLine[]>(editable ? (flat as Extract<Condition, { field: string }>[]).map(fromCond) : []);
  const [thens, setThens] = useState<ActLine[]>(d ? d.then.map(fromAct) : [newAct()]);
  const [elses, setElses] = useState<ActLine[]>(d ? d.else.map(fromAct) : []);
  const { busy, run, fieldError, otherErrors } = useAction();

  const attrs = entity.attributes;
  const fieldOptions = [{ code: 'code', name: 'Code' }, { code: 'name', name: 'Name' }, ...attrs];
  const typeOf = (f: string) => attrs.find((a) => a.code === f)?.dataType ?? 'text';
  // Values travel as text (the server reads them in the field's type), Yes/No as a boolean, empty as null.
  const operand = (o: Opnd, target: string): Operand => (o.from === 'field' ? { field: o.text }
    : { value: o.text === '' ? null : typeOf(target) === 'bool' ? o.text === 'true' : o.text });
  const num = (s: string) => (s.trim() === '' ? undefined : Number(s));

  function toCondition(c: CondLine): Condition {
    if (c.op === 'blank' || c.op === 'notBlank') return { field: c.field, op: c.op };
    if (c.op === 'matches') return { field: c.field, op: c.op, pattern: c.pattern };
    if (c.op === 'between') return { field: c.field, op: c.op, from: operand(c.lo, c.field), to: operand(c.to, c.field) };
    return { field: c.field, op: c.op, to: operand(c.to, c.field) };
  }
  function toAction(a: ActLine): RuleAction {
    switch (a.kind) {
      case 'required': case 'invalid': return { kind: a.kind, field: a.field };
      case 'compare': return { kind: a.kind, field: a.field, op: a.op, to: operand(a.to, a.field) };
      case 'length': {
        const min = num(a.min), max = num(a.max);
        return { kind: a.kind, field: a.field, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
      }
      case 'pattern': return { kind: a.kind, field: a.field, pattern: a.pattern };
      case 'default': return { kind: a.kind, field: a.field, to: operand(a.to, a.field) };
      // several parts are joined as text, so their values stay text
      case 'derive': return { kind: a.kind, field: a.field, parts: a.parts.map((p) => operand(p, a.parts.length === 1 ? a.field : 'code')) };
    }
  }

  function submit(ev: FormEvent) {
    ev.preventDefault();
    const definition: RuleDefinition = {
      when: !editable ? when : conds.length ? { [join]: conds.map(toCondition) } as Condition : null,
      then: thens.map(toAction), else: elses.map(toAction), severity,
      ...(message.trim() ? { message: message.trim() } : {}),
    };
    void run(() => mdm('saveBusinessRule', {
      ...where, ...(rule ? { id: rule.id } : {}), name: name.trim(), ...(rule?.description ? { description: rule.description } : {}),
      enabled, priority: priority.trim() === '' ? DEFAULT_PRIORITY : Number(priority), definition,
    }), onSaved);
  }

  // Definition errors name a field (or none); they show at the foot, prefixed with the field's name.
  const others = otherErrors(RULE_FIELDS).map((e) => (e.field ? { ...e, message: `${fieldLabel(e.field, attrs)}: ${e.message}` } : e));
  const fieldSelect = (label: string, value: string, set: (v: string) => void) => (
    <Field label={label}>
      {(p) => (
        <select {...p} className={controlClass} value={value} onChange={(e) => set(e.target.value)}>
          {fieldOptions.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
          {/* a field no longer on the entity (retired) keeps its value, so a save does not change it unseen */}
          {!fieldOptions.some((a) => a.code === value) && <option value={value}>{value}</option>}
        </select>
      )}
    </Field>
  );
  const opnd = (label: string, o: Opnd, target: string, set: (o: Opnd) => void) => (
    <div role="group" aria-label={label} className="flex flex-wrap items-end gap-2">
      <Field label="Value from" className="w-36">
        {(p) => (
          <select {...p} className={controlClass} value={o.from} onChange={(e) => set({ from: e.target.value as Opnd['from'], text: e.target.value === 'field' ? 'name' : '' })}>
            <option value="value">Typed value</option>
            <option value="field">Another field</option>
          </select>
        )}
      </Field>
      {o.from === 'field' ? fieldSelect('Other field', o.text, (text) => set({ ...o, text })) : typeOf(target) === 'bool' ? (
        <Field label="Value">
          {(p) => (
            <select {...p} className={controlClass} value={o.text} onChange={(e) => set({ ...o, text: e.target.value })}>
              <option value="">Empty</option><option value="true">Yes</option><option value="false">No</option>
            </select>
          )}
        </Field>
      ) : (
        <Field label="Value">{(p) => <input {...p} className={controlClass} value={o.text} onChange={(e) => set({ ...o, text: e.target.value })} />}</Field>
      )}
    </div>
  );
  const patternInput = (value: string, set: (v: string) => void) => (
    <Field label="Pattern" hint="A regular expression, at most 200 characters">
      {(p) => <input {...p} className={`${controlClass} font-monospace`} maxLength={200} value={value} onChange={(e) => set(e.target.value)} />}
    </Field>
  );
  const remove = (onClick: () => void) => <div><Button variant="ghost" onClick={onClick}>Remove</Button></div>;

  const actionLines = (label: string, list: ActLine[], set: (f: (l: ActLine[]) => ActLine[]) => void, min: number) => list.map((a, i) => {
    const up = (x: Partial<ActLine>) => set((l) => l.map((y, j) => (j === i ? { ...y, ...x } : y)));
    return (
      <div key={i} role="group" aria-label={`${label} ${i + 1}`} className="flex flex-wrap items-end gap-3 border-l-2 border-border pl-3">
        <Field label="Action">
          {(p) => (
            <select {...p} className={controlClass} value={a.kind} onChange={(e) => up({ kind: e.target.value as Kind })}>
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
          )}
        </Field>
        {fieldSelect('Field', a.field, (field) => up({ field }))}
        {a.kind === 'compare' && <>
          <Field label="Comparison">
            {(p) => (
              <select {...p} className={controlClass} value={a.op} onChange={(e) => up({ op: e.target.value as Cmp })}>
                {(Object.keys(CMP_LABEL) as Cmp[]).map((k) => <option key={k} value={k}>{CMP_LABEL[k]}</option>)}
              </select>
            )}
          </Field>
          {opnd('Compared with', a.to, a.field, (to) => up({ to }))}
        </>}
        {a.kind === 'length' && <>
          <Field label="Minimum length" className="w-32">{(p) => <input {...p} type="number" min={0} className={controlClass} value={a.min} onChange={(e) => up({ min: e.target.value })} />}</Field>
          <Field label="Maximum length" className="w-32">{(p) => <input {...p} type="number" min={0} className={controlClass} value={a.max} onChange={(e) => up({ max: e.target.value })} />}</Field>
        </>}
        {a.kind === 'pattern' && patternInput(a.pattern, (pattern) => up({ pattern }))}
        {a.kind === 'default' && opnd('Default', a.to, a.field, (to) => up({ to }))}
        {a.kind === 'derive' && <>
          {a.parts.map((pt, k) => (
            <div key={k} className="flex items-end gap-1">
              {opnd(`Part ${k + 1}`, pt, a.parts.length === 1 ? a.field : 'code', (o) => up({ parts: a.parts.map((x, m) => (m === k ? o : x)) }))}
              {a.parts.length > 1 && <Button variant="ghost" aria-label={`Remove part ${k + 1}`} onClick={() => up({ parts: a.parts.filter((_, m) => m !== k) })}>Remove</Button>}
            </div>
          ))}
          <div><Button variant="secondary" onClick={() => up({ parts: [...a.parts, blankOpnd()] })}>Add part</Button></div>
        </>}
        {list.length > min && remove(() => set((l) => l.filter((_, j) => j !== i)))}
      </div>
    );
  });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 rounded-[var(--radius)] border border-border p-3">
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_8rem_10rem_auto]">
        <Field label="Rule name" error={fieldError('name')}>
          {(p) => <input {...p} className={controlClass} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Priority" error={fieldError('priority')}>
          {(p) => <input {...p} type="number" step={1} className={controlClass} value={priority} onChange={(e) => setPriority(e.target.value)} />}
        </Field>
        <Field label="Severity">
          {(p) => (
            <select {...p} className={controlClass} value={severity} onChange={(e) => setSeverity(e.target.value as RuleDefinition['severity'])}>
              <option value="error">Error: refuse the save</option>
              <option value="warning">Warning: save and keep the issue</option>
            </select>
          )}
        </Field>
        <Field label="Enabled" inline error={fieldError('enabled')}>
          {(p) => <input {...p} type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />}
        </Field>
      </div>
      <Field label="Message (optional)" hint="Shown instead of the generated text. Values can't be inserted.">
        {(p) => <input {...p} maxLength={500} className={controlClass} value={message} onChange={(e) => setMessage(e.target.value)} />}
      </Field>

      <h5 className="text-130 font-semibold">When</h5>
      {!editable ? <p className="text-200 text-muted-foreground">This condition was set outside the Designer and is kept as it is.</p> : <>
        {conds.length === 0 && <p className="text-200 text-muted-foreground">No condition: the rule always applies.</p>}
        {conds.length > 1 && (
          <Field label="Conditions must" className="max-w-xs">
            {(p) => (
              <select {...p} className={controlClass} value={join} onChange={(e) => setJoin(e.target.value as 'all' | 'any')}>
                <option value="all">All be true</option>
                <option value="any">Any be true</option>
              </select>
            )}
          </Field>
        )}
        {conds.map((c, i) => {
          const up = (x: Partial<CondLine>) => setConds((l) => l.map((y, j) => (j === i ? { ...y, ...x } : y)));
          return (
            <div key={i} role="group" aria-label={`Condition ${i + 1}`} className="flex flex-wrap items-end gap-3 border-l-2 border-border pl-3">
              {fieldSelect('Field', c.field, (field) => up({ field }))}
              <Field label="Comparison">
                {(p) => (
                  <select {...p} className={controlClass} value={c.op} onChange={(e) => up({ op: e.target.value as CondOp })}>
                    {(Object.keys(OP_LABEL) as CondOp[]).map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}
                  </select>
                )}
              </Field>
              {c.op === 'matches' ? patternInput(c.pattern, (pattern) => up({ pattern }))
                : c.op === 'between' ? <>{opnd('From', c.lo, c.field, (lo) => up({ lo }))}{opnd('To', c.to, c.field, (to) => up({ to }))}</>
                : c.op !== 'blank' && c.op !== 'notBlank' && opnd('Compared with', c.to, c.field, (to) => up({ to }))}
              {remove(() => setConds((l) => l.filter((_, j) => j !== i)))}
            </div>
          );
        })}
        <div><Button variant="secondary" onClick={() => setConds((l) => [...l, newCond()])}>Add condition</Button></div>
      </>}

      <h5 className="text-130 font-semibold">Then</h5>
      {actionLines('Then action', thens, setThens, 1)}
      <div><Button variant="secondary" onClick={() => setThens((l) => [...l, newAct()])}>Add then action</Button></div>
      <h5 className="text-130 font-semibold">Else</h5>
      {actionLines('Else action', elses, setElses, 0)}
      <div><Button variant="secondary" onClick={() => setElses((l) => [...l, newAct()])}>Add else action</Button></div>

      <FormErrors errors={others} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy}>Save rule</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
