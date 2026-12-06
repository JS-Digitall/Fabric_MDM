import { useState, type FormEvent } from 'react';
import type { CatalogDto, EntityDto, ModelDto, ScopeAttrs } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { AttributeForm } from './AttributeForm';
import { formatRoute } from './route';
import { controlClass, useAction } from './form';
import { Button, Field, FormErrors } from './ui';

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
    <div className="flex flex-col gap-8">
      <section aria-labelledby="models-h" className="flex flex-col gap-3">
        <h2 id="models-h" className="font-heading text-2xl">Models</h2>
        {catalog.models.length === 0
          ? <p className="text-muted-foreground">No models yet{catalog.caller.canCreateModels ? '. Create the first one below.' : '. Ask an administrator for access.'}</p>
          : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {catalog.models.map((m) => (
                <li key={m.code}>
                  <a href={formatRoute({ view: 'model', model: m.code })} className="block rounded-[var(--radius-lg)] border border-border bg-card p-4 hover:border-primary">
                    <span className="font-heading text-lg">{m.name}</span>
                    <span className="ml-2 font-monospace text-xs text-muted-foreground">{m.code}</span>
                    <span className="mt-1 block text-sm text-muted-foreground">{m.description ?? `${m.entities.length} ${m.entities.length === 1 ? 'entity' : 'entities'}`}</span>
                  </a>
                </li>
              ))}
            </ul>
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
      <h2 id="new-model-h" className="mb-3 font-heading text-lg">New model</h2>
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
          <div><Button type="submit" disabled={busy}>Create model</Button></div>
        </div>
      </form>
    </section>
  );
}

function ModelView({ catalog, model, onChanged }: { catalog: CatalogDto; model: ModelDto; onChanged: () => void }) {
  return (
    <div className="flex flex-col gap-8">
      <header>
        <p className="font-monospace text-xs text-muted-foreground">{model.code}</p>
        <h2 className="font-heading text-2xl">{model.name}</h2>
        {model.description && <p className="text-muted-foreground">{model.description}</p>}
      </header>
      {model.entities.length === 0 && <p className="text-muted-foreground">This model has no entities yet.</p>}
      {model.entities.map((e) => <EntityCard key={e.code} catalog={catalog} model={model} entity={e} onChanged={onChanged} />)}
      {model.canAdmin && <NewEntityForm modelCode={model.code} onCreated={onChanged} />}
    </div>
  );
}

function EntityCard({ catalog, model, entity, onChanged }: { catalog: CatalogDto; model: ModelDto; entity: EntityDto; onChanged: () => void }) {
  const attrs = [...entity.attributes].sort((a, b) => a.displayOrder - b.displayOrder);
  const headId = `entity-${model.code}-${entity.code}`;
  return (
    <section aria-labelledby={headId} className="flex flex-col gap-4 rounded-[var(--radius-lg)] border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h3 id={headId} className="font-heading text-xl">{entity.name}</h3>
        <span className="font-monospace text-xs text-muted-foreground">{entity.code}</span>
        {entity.isReference && <span className="rounded-sm bg-accent px-1.5 py-0.5 text-xs text-accent-foreground">Reference list</span>}
        <a className="ml-auto text-sm text-brand-foreground underline-offset-2 hover:underline" href={formatRoute({ view: 'entity', model: model.code, entity: entity.code })}>
          Members<span className="sr-only"> of {entity.name}</span> →
        </a>
      </div>
      {attrs.length === 0 ? <p className="text-sm text-muted-foreground">Only the built-in fields (code, name, status) so far.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Attributes of {entity.name}</caption>
            <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
              <tr><th scope="col" className="py-1.5 pr-4 font-medium">Code</th><th scope="col" className="pr-4 font-medium">Name</th><th scope="col" className="pr-4 font-medium">Type</th><th scope="col" className="pr-4 font-medium">Mandatory</th><th scope="col" className="font-medium">Default</th></tr>
            </thead>
            <tbody>
              {attrs.map((a) => (
                <tr key={a.code} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5 pr-4 font-monospace">{a.code}</td>
                  <td className="pr-4">{a.name}</td>
                  <td className="pr-4">{typeText(catalog, a)}</td>
                  <td className="pr-4">{a.mandatory ? 'Yes' : 'No'}</td>
                  <td className="font-monospace">{a.defaultValue ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {entity.canAdmin && attrs.length > 0 && <ScopePicker model={model} entity={entity} onSaved={onChanged} />}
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
      <p className="text-xs text-muted-foreground">Role grants can be limited to values of these attributes.</p>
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
      <h3 id="new-entity-h" className="mb-3 font-heading text-lg">New entity</h3>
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
          <div><Button type="submit" disabled={busy}>Create entity</Button></div>
        </div>
      </form>
    </section>
  );
}
