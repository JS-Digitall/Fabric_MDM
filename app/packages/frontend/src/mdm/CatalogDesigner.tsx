import { useState, type FormEvent } from 'react';
import type { CatalogDto, EntityDto, ModelDto, ScopeAttrs } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { AttributeEditor } from './AttributeEditor';
import { AttributeForm } from './AttributeForm';
import { BusinessRules } from './BusinessRules';
import { DuplicateRules } from './DuplicateRules';
import { Hierarchies } from './Hierarchies';
import { ModelLock } from './ModelLock';
import { formatRoute } from './route';
import { Button, controlClass, DataTable, EmptyState, Field, FormErrors, MaskedValue, PageHeader } from '@/ui';
import { useAction } from './form';

const TYPE_LABEL: Record<string, string> = { text: 'Text', int: 'Whole number', decimal: 'Decimal', date: 'Date', bool: 'Yes / no', reference: 'Reference' };

/** Model list (no `model`) or one model's entities and attributes. Admin forms appear only where the caller may use them. */
export function CatalogDesigner({ catalog, model, onChanged }: { catalog: CatalogDto; model?: string; onChanged: () => void }) {
  if (model === undefined) return <ModelList catalog={catalog} onChanged={onChanged} />;
  const m = catalog.models.find((x) => x.code === model);
  if (!m) return <p className="text-muted-foreground">No model “{model}”, or you have no access to it. <a className="text-brand-foreground underline" href={formatRoute({ view: 'home' })}>All models</a></p>;
  return <ModelView catalog={catalog} model={m} onChanged={onChanged} />;
}

function ModelList({ catalog, onChanged }: { catalog: CatalogDto; onChanged: () => void }) {
  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <section className="flex flex-col gap-3">
        <PageHeader title="Models" meta={`${catalog.models.length} ${catalog.models.length === 1 ? 'model' : 'models'}`} />
        {catalog.models.length === 0
          ? <EmptyState title="No models yet">{catalog.caller.canCreateModels ? 'Create the first one below.' : 'Ask an administrator for access.'}</EmptyState>
          : (
            <div className="overflow-x-auto rounded-[var(--radius)] border border-border bg-card">
              <DataTable caption="Models" columns={[
                { key: 'name', header: 'Name' }, { key: 'code', header: 'Code' },
                { key: 'entities', header: 'Entities', align: 'right' }, { key: 'description', header: 'Description' },
              ]} rows={catalog.models.map((m) => ({
                name: <a href={formatRoute({ view: 'model', model: m.code })} className="font-semibold text-brand-foreground underline-offset-2 hover:underline">{m.name}</a>,
                code: <span className="font-monospace text-200 text-muted-foreground">{m.code}</span>,
                entities: m.entities.length,
                description: <span className="text-muted-foreground">{m.description ?? '—'}</span>,
              }))} />
            </div>
          )}
      </section>
      {catalog.caller.canCreateModels && <NewModelForm onCreated={onChanged} />}
    </div>
  );
}

function NewModelForm({ onCreated }: { onCreated: () => void }) {
  const [f, setF] = useState({ code: '', name: '', description: '' });
  const { busy, run, fieldError, otherErrors } = useAction();
  function submit(ev: FormEvent) {
    ev.preventDefault();
    const d = f.description.trim();
    void run(() => mdm('createModel', { code: f.code.trim(), name: f.name.trim(), ...(d ? { description: d } : {}) }), () => {
      setF({ code: '', name: '', description: '' });
      onCreated();
    });
  }
  return (
    <section aria-labelledby="new-model-h" className="max-w-xl">
      <h2 id="new-model-h" className="mb-3 text-400 font-semibold">New model</h2>
      <form onSubmit={submit} noValidate className="grid gap-3 sm:grid-cols-2">
        <Field label="Code" error={fieldError('code')} hint="Becomes the SQL schema name">
          {(p) => <input {...p} className={`${controlClass} font-monospace`} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />}
        </Field>
        <Field label="Name" error={fieldError('name')}>
          {(p) => <input {...p} className={controlClass} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}
        </Field>
        <Field label="Description" error={fieldError('description')} className="sm:col-span-2">
          {(p) => <input {...p} className={controlClass} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />}
        </Field>
        <div className="flex flex-col gap-2 sm:col-span-2">
          <FormErrors errors={otherErrors(['code', 'name', 'description'])} />
          <div><Button type="submit" busy={busy}>Create model</Button></div>
        </div>
      </form>
    </section>
  );
}

function ModelView({ catalog, model, onChanged }: { catalog: CatalogDto; model: ModelDto; onChanged: () => void }) {
  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <header className="flex flex-col gap-1">
        <PageHeader title={model.name} meta={<span className="font-monospace">{model.code}</span>} />
        {model.description && <p className="text-130 text-muted-foreground">{model.description}</p>}
      </header>
      {model.entities.length === 0 && <EmptyState title="This model has no entities yet." />}
      {model.entities.map((e) => <EntityCard key={e.code} catalog={catalog} model={model} entity={e} onChanged={onChanged} />)}
      <Hierarchies catalog={catalog} model={model} onSaved={onChanged} />
      <ModelLock model={model} onChanged={onChanged} />
      {model.canAdmin && <NewEntityForm modelCode={model.code} onCreated={onChanged} />}
    </div>
  );
}

function EntityCard({ catalog, model, entity, onChanged }: { catalog: CatalogDto; model: ModelDto; entity: EntityDto; onChanged: () => void }) {
  const attrs = [...entity.attributes].sort((a, b) => a.displayOrder - b.displayOrder);
  const headId = `entity-${model.code}-${entity.code}`;
  return (
    <section aria-labelledby={headId} className="flex flex-col gap-3 rounded-[var(--radius)] border border-border bg-card p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 id={headId} className="text-400 font-semibold">{entity.name}</h3>
        <span className="font-monospace text-200 text-muted-foreground">{entity.code}</span>
        {entity.isReference && <span className="rounded-[var(--radius)] border border-border px-1.5 text-200 text-muted-foreground">Reference list</span>}
        <a className="ml-auto text-130 font-semibold text-brand-foreground underline-offset-2 hover:underline" href={formatRoute({ view: 'entity', model: model.code, entity: entity.code })}>
          Members<span className="sr-only"> of {entity.name}</span> →
        </a>
      </div>
      {attrs.length === 0 ? <p className="text-130 text-muted-foreground">Only the built-in fields (code, name, status) so far.</p> : (
        <div className="overflow-x-auto border-y border-border">
          <DataTable caption={`Attributes of ${entity.name}`} columns={[
            { key: 'name', header: 'Name' }, { key: 'code', header: 'Code' }, { key: 'type', header: 'Type' },
            { key: 'mandatory', header: 'Required' }, { key: 'default', header: 'Default' },
          ]} rows={attrs.map((a) => ({
            name: a.name, code: <span className="font-monospace text-200">{a.code}</span>, type: typeText(catalog, a),
            mandatory: a.mandatory ? 'Yes' : 'No',
            // The server withholds a default the admin may not read: mark it hidden rather than empty.
            default: a.access === 'none' ? <MaskedValue /> : <span className="font-monospace text-200">{a.defaultValue ?? '—'}</span>,
          }))} />
        </div>
      )}
      {entity.canAdmin && <EditModeSwitch model={model} entity={entity} onSaved={onChanged} />}
      {entity.canAdmin && attrs.length > 0 && <ScopePicker model={model} entity={entity} onSaved={onChanged} />}
      {entity.canAdmin && <DuplicateRules model={model} entity={entity} onSaved={onChanged} />}
      {entity.canAdmin && <BusinessRules model={model} entity={entity} onSaved={onChanged} />}
      {entity.canAdmin && (attrs.length > 0 || !!entity.retired?.length) && <AttributeEditor modelCode={model.code} entity={entity} onSaved={onChanged} />}
      {entity.canAdmin && <AttributeForm catalog={catalog} modelCode={model.code} entityCode={entity.code} onAdded={onChanged} />}
    </section>
  );
}

function typeText(catalog: CatalogDto, a: EntityDto['attributes'][number]): string {
  if (a.dataType === 'text') return a.length ? `Text (${a.length})` : 'Text';
  if (a.dataType === 'decimal') return `Decimal (${a.precision ?? 18}, ${a.scale ?? 2})`;
  if (a.dataType === 'reference' && a.reference) {
    const m = catalog.models.find((x) => x.code === a.reference!.modelCode);
    const e = m?.entities.find((x) => x.code === a.reference!.entityCode);
    return `→ ${e?.name ?? a.reference.entityCode}`;
  }
  return TYPE_LABEL[a.dataType] ?? a.dataType;
}

/** Approval on or off; switching off is refused while requests are open, and the refusal shows here. */
function EditModeSwitch({ model, entity, onSaved }: { model: ModelDto; entity: EntityDto; onSaved: () => void }) {
  const { busy, run, otherErrors } = useAction();
  return (
    <div className="flex flex-col gap-2">
      <Field label="Changes need approval" inline>
        {(p) => <input {...p} type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={entity.editMode === 'approval'} disabled={busy}
          onChange={(e) => void run(() => mdm('setEditMode', { modelCode: model.code, entityCode: entity.code, editMode: e.target.checked ? 'approval' : 'direct' }), onSaved)} />}
      </Field>
      <FormErrors errors={otherErrors([])} />
    </div>
  );
}

function ScopePicker({ model, entity, onSaved }: { model: ModelDto; entity: EntityDto; onSaved: () => void }) {
  const [scope, setScope] = useState<ScopeAttrs>(entity.scopeAttrs);
  const { busy, run, otherErrors } = useAction();
  const changed = scope.some((s, i) => s !== entity.scopeAttrs[i]);
  return (
    <form
      noValidate
      onSubmit={(ev) => { ev.preventDefault(); void run(() => mdm('setScopeAttrs', { modelCode: model.code, entityCode: entity.code, scopeAttrs: scope }), onSaved); }}
      className="flex flex-col gap-2"
    >
      <div className="grid items-end gap-3 sm:grid-cols-4">
        {([0, 1, 2] as const).map((i) => (
          <Field key={i} label={`Scope dimension ${i + 1}`}>
            {(p) => (
              <select {...p} className={controlClass} value={scope[i] ?? ''} onChange={(e) => {
                const next = [...scope] as ScopeAttrs; next[i] = e.target.value || null; setScope(next);
              }}>
                <option value="">None</option>
                {entity.attributes.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
              </select>
            )}
          </Field>
        ))}
        <div><Button type="submit" variant="secondary" disabled={busy || !changed}>Save scope</Button></div>
      </div>
      <p className="text-200 text-muted-foreground">Role grants can be limited to values of these attributes.</p>
      <FormErrors errors={otherErrors([])} />
    </form>
  );
}

function NewEntityForm({ modelCode, onCreated }: { modelCode: string; onCreated: () => void }) {
  const [f, setF] = useState({ code: '', name: '', isReference: false });
  const { busy, run, fieldError, otherErrors } = useAction();
  function submit(ev: FormEvent) {
    ev.preventDefault();
    void run(() => mdm('createEntity', { modelCode, code: f.code.trim(), name: f.name.trim(), isReference: f.isReference }), () => {
      setF({ code: '', name: '', isReference: false });
      onCreated();
    });
  }
  return (
    <section aria-labelledby="new-entity-h" className="max-w-xl">
      <h3 id="new-entity-h" className="mb-3 text-400 font-semibold">New entity</h3>
      <form onSubmit={submit} noValidate className="grid gap-3 sm:grid-cols-2">
        <Field label="Code" error={fieldError('code')} hint="Becomes the table name">
          {(p) => <input {...p} className={`${controlClass} font-monospace`} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />}
        </Field>
        <Field label="Name" error={fieldError('name')}>
          {(p) => <input {...p} className={controlClass} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}
        </Field>
        <Field label="Reference list (lookup values such as regions)" inline className="sm:col-span-2">
          {(p) => <input {...p} type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={f.isReference} onChange={(e) => setF({ ...f, isReference: e.target.checked })} />}
        </Field>
        <div className="flex flex-col gap-2 sm:col-span-2">
          <FormErrors errors={otherErrors(['code', 'name'])} />
          <div><Button type="submit" busy={busy}>Create entity</Button></div>
        </div>
      </form>
    </section>
  );
}
