import { useState, type FormEvent } from 'react';
import type { DuplicateRuleDto, DuplicateRuleField, EntityDto, MatchMethod, ModelDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, Field, FormErrors, InlineConfirm } from '@/ui';
import { useAction } from './form';

const METHOD_LABEL: Record<MatchMethod, string> = { exact: 'Exact', normalized: 'Ignore case and punctuation', fuzzy: 'Similar' };
const MAX_RULES = 10;
const MAX_FIELDS = 5;
const DEFAULT_PCT = 85;

type Line = { field: string; method: MatchMethod; pct: string };

/** Admins' editor for an entity's possible-duplicate rules: one line per rule, and an inline form to add or edit one. */
export function DuplicateRules({ model, entity, onSaved }: { model: ModelDto; entity: EntityDto; onSaved: () => void }) {
  const [editing, setEditing] = useState<DuplicateRuleDto | 'new' | null>(null);
  const fieldName = (f: string) => (f === 'name' ? 'Name' : entity.attributes.find((a) => a.code === f)?.name ?? f);
  const describe = (r: DuplicateRuleDto) => `${r.name}: ${r.fields.map((f) =>
    `${fieldName(f.field)} (${METHOD_LABEL[f.method]}${f.method === 'fuzzy' ? ` ≥ ${Math.round((f.threshold ?? DEFAULT_PCT / 100) * 100)}%` : ''})`).join(' + ')}`;
  const done = () => { setEditing(null); onSaved(); };

  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">Duplicate rules</h4>
      <p className="text-200 text-muted-foreground">Members that match any rule are flagged as possible duplicates. Nothing is blocked.</p>
      {entity.duplicateRules.length > 0 && (
        <ul className="flex flex-col gap-1">
          {entity.duplicateRules.map((r) => (
            <RuleLine key={r.id} model={model} entity={entity} rule={r} text={describe(r)} onEdit={() => setEditing(r)} onDeleted={done} />
          ))}
        </ul>
      )}
      {editing ? (
        <RuleForm model={model} entity={entity} rule={editing === 'new' ? undefined : editing} onSaved={done} onCancel={() => setEditing(null)} />
      ) : (
        <div><Button variant="secondary" disabled={entity.duplicateRules.length >= MAX_RULES} onClick={() => setEditing('new')}>Add rule</Button></div>
      )}
    </div>
  );
}

function RuleLine({ model, entity, rule, text, onEdit, onDeleted }: {
  model: ModelDto; entity: EntityDto; rule: DuplicateRuleDto; text: string; onEdit: () => void; onDeleted: () => void;
}) {
  const { busy, run, otherErrors } = useAction();
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-130">{text}</span>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" aria-label={`Edit ${rule.name}`} onClick={onEdit}>Edit</Button>
          <InlineConfirm label="Delete" question={`Delete rule ${rule.name}?`} confirmLabel="Delete rule" busy={busy}
            onConfirm={() => void run(() => mdm('deleteDuplicateRule', { modelCode: model.code, entityCode: entity.code, id: rule.id }), onDeleted)} />
        </div>
      </div>
      <FormErrors errors={otherErrors([])} />
    </li>
  );
}

function RuleForm({ model, entity, rule, onSaved, onCancel }: {
  model: ModelDto; entity: EntityDto; rule?: DuplicateRuleDto; onSaved: () => void; onCancel: () => void;
}) {
  const [name, setName] = useState(rule?.name ?? '');
  const [lines, setLines] = useState<Line[]>(rule
    ? rule.fields.map((f) => ({ field: f.field, method: f.method, pct: String(Math.round((f.threshold ?? DEFAULT_PCT / 100) * 100)) }))
    : [{ field: 'name', method: 'exact', pct: String(DEFAULT_PCT) }]);
  const { busy, run, fieldError, otherErrors } = useAction();
  const isText = (f: string) => f === 'name' || entity.attributes.find((a) => a.code === f)?.dataType === 'text';
  const update = (i: number, l: Partial<Line>) => setLines((ls) => ls.map((x, j) => {
    if (j !== i) return x;
    const next = { ...x, ...l };
    return isText(next.field) ? next : { ...next, method: 'exact' };
  }));

  function submit(ev: FormEvent) {
    ev.preventDefault();
    const fields: DuplicateRuleField[] = lines.map((l) => (l.method === 'fuzzy'
      ? { field: l.field, method: l.method, threshold: Number(l.pct) / 100 }
      : { field: l.field, method: l.method }));
    void run(() => mdm('saveDuplicateRule', {
      modelCode: model.code, entityCode: entity.code, ...(rule ? { id: rule.id } : {}), name: name.trim(), fields,
    }), onSaved);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 rounded-[var(--radius)] border border-border p-3">
      <Field label="Rule name" error={fieldError('name')} className="max-w-sm">
        {(p) => <input {...p} className={controlClass} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      {lines.map((l, i) => (
        <div key={i} role="group" aria-label={`Rule field ${i + 1}`} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_8rem_auto]">
          <Field label="Field" error={fieldError(`fields.${i}`)}>
            {(p) => (
              <select {...p} className={controlClass} value={l.field} onChange={(e) => update(i, { field: e.target.value })}>
                <option value="name">Name</option>
                {entity.attributes.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
              </select>
            )}
          </Field>
          <Field label="Method">
            {(p) => (
              <select {...p} className={controlClass} value={l.method} onChange={(e) => update(i, { method: e.target.value as MatchMethod })}>
                {(isText(l.field) ? (['exact', 'normalized', 'fuzzy'] as const) : (['exact'] as const))
                  .map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
              </select>
            )}
          </Field>
          {l.method === 'fuzzy' ? (
            <Field label="Similarity %">
              {(p) => <input {...p} type="number" min={50} max={100} step={1} className={controlClass} value={l.pct}
                onChange={(e) => update(i, { pct: e.target.value })} />}
            </Field>
          ) : <span />}
          <div>
            {lines.length > 1 && <Button variant="ghost" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove</Button>}
          </div>
        </div>
      ))}
      <FormErrors errors={otherErrors(['name', ...lines.map((_, i) => `fields.${i}`)])} />
      <div className="flex flex-wrap gap-2">
        {lines.length < MAX_FIELDS && (
          <Button variant="secondary" onClick={() => setLines((ls) => [...ls, { field: 'name', method: 'exact', pct: String(DEFAULT_PCT) }])}>Add field</Button>
        )}
        <Button type="submit" busy={busy}>Save rule</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
