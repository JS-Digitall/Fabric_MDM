import { useEffect, useState, type FormEvent } from 'react';
import type { CatalogDto, EntityDto, HierarchyDefinition, HierarchyDto, HierarchyReleaseDto, ModelDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, DataTable, Dialog, ErrorState, Field, formatDateTime, formatInt, FormErrors, InlineConfirm, LoadingState, Notice } from '@/ui';
import { useAction } from './form';
import { chain, findEntity } from './hierarchy-chain';
import { formatRoute } from './route';

const MAX_STEPS = 9;
const MAX_NOTE = 500;
const FORM_FIELDS = ['code', 'name', 'description', 'leaf'];
const referenceAttrs = (e: EntityDto | undefined) => e?.attributes.filter((a) => a.dataType === 'reference' && a.reference) ?? [];

/** A model's derived hierarchies: links to their trees for everyone, and add, edit, delete and publish for model administrators. */
export function Hierarchies({ catalog, model, onSaved }: { catalog: CatalogDto; model: ModelDto; onSaved: () => void }) {
  const [editing, setEditing] = useState<HierarchyDto | 'new' | null>(null);
  const done = () => { setEditing(null); onSaved(); };
  if (!model.canAdmin && model.hierarchies.length === 0) return null;
  return (
    <section aria-labelledby={`hierarchies-${model.code}`} className="flex flex-col gap-2 rounded-[var(--radius)] border border-border bg-card p-4">
      <h3 id={`hierarchies-${model.code}`} className="text-400 font-semibold">Hierarchies</h3>
      <p className="text-200 text-muted-foreground">A hierarchy follows reference attributes up from a leaf entity, such as products under their categories.</p>
      {model.hierarchies.length > 0 && (
        <ul className="flex flex-col gap-1">
          {model.hierarchies.map((h) => (
            <HierarchyLine key={h.code} catalog={catalog} model={model} hierarchy={h} onEdit={() => setEditing(h)} onDeleted={done} />
          ))}
        </ul>
      )}
      {model.canAdmin && (editing ? (
        <HierarchyForm key={editing === 'new' ? 'new' : editing.code} catalog={catalog} model={model} hierarchy={editing === 'new' ? undefined : editing}
          onSaved={done} onCancel={() => setEditing(null)} />
      ) : (
        <div><Button variant="secondary" onClick={() => setEditing('new')}>Add hierarchy</Button></div>
      ))}
    </section>
  );
}

function HierarchyLine({ catalog, model, hierarchy: h, onEdit, onDeleted }: {
  catalog: CatalogDto; model: ModelDto; hierarchy: HierarchyDto; onEdit: () => void; onDeleted: () => void;
}) {
  const { busy, run, otherErrors } = useAction();
  const [releases, setReleases] = useState(false);
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <a href={formatRoute({ view: 'hierarchy', model: model.code, hierarchy: h.code })}
          className="text-130 font-semibold text-brand-foreground underline-offset-2 hover:underline">{h.name}</a>
        <span className="font-monospace text-200 text-muted-foreground">{h.code}</span>
        <span className="text-200 text-muted-foreground">{chain(catalog, h).preview}</span>
        {model.canAdmin && (
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" variant="ghost" aria-label={`Edit ${h.name}`} onClick={onEdit}>Edit</Button>
            <Button size="sm" variant="secondary" onClick={() => setReleases(true)}>Releases</Button>
            <InlineConfirm label="Delete" question={`Delete hierarchy ${h.name}?`} confirmLabel="Delete hierarchy" busy={busy}
              onConfirm={() => void run(() => mdm('deleteHierarchy', { modelCode: model.code, code: h.code }), onDeleted)} />
          </div>
        )}
      </div>
      <FormErrors errors={otherErrors([])} />
      <Dialog open={releases} onClose={() => setReleases(false)} title={`Releases of ${h.name}`} wide
        footer={<Button variant="ghost" onClick={() => setReleases(false)}>Close</Button>}>
        {releases && <HierarchyReleases modelCode={model.code} hierarchyCode={h.code} />}
      </Dialog>
    </li>
  );
}

/** A hierarchy's releases, newest first, and Publish for the next one. */
function HierarchyReleases({ modelCode, hierarchyCode }: { modelCode: string; hierarchyCode: string }) {
  const [releases, setReleases] = useState<HierarchyReleaseDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  const [published, setPublished] = useState<HierarchyReleaseDto | null>(null);
  const { busy, run, fieldError, otherErrors, clear } = useAction();

  useEffect(() => {
    let live = true;
    mdm('listHierarchyReleases', { modelCode, hierarchyCode }).then(
      (r) => { if (live) { setReleases(r); setLoadError(null); } },
      (e: unknown) => { if (live) setLoadError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [modelCode, hierarchyCode, reload]);

  const publish = () => {
    const trimmed = note.trim();
    void run(() => mdm('publishHierarchy', { modelCode, hierarchyCode, ...(trimmed ? { note: trimmed } : {}) }), (r) => {
      setPublished(r); setConfirming(false); setNote(''); setReload((n) => n + 1);
    });
  };

  return (
    <section aria-label="Releases" className="flex flex-col gap-3">
      <p className="text-130 text-muted-foreground">A release is a snapshot of the active members for analytics, in table <code>pub.{modelCode}_{hierarchyCode}</code>.</p>
      {published && <Notice tone="info">Release {published.number} published · {formatInt(published.nodeCount)} {published.nodeCount === 1 ? 'node' : 'nodes'}</Notice>}
      {confirming ? (
        <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-border p-3">
          <Field label="Note" hint="Optional, shown in the release list" error={fieldError('note')} capacity={{ used: note.length, max: MAX_NOTE }}>
            {(p) => <input {...p} className={controlClass} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <FormErrors errors={otherErrors(['note'])} />
          <div className="flex gap-2">
            <Button size="sm" busy={busy} onClick={publish}>Publish release</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setConfirming(false); clear(); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div><Button size="sm" onClick={() => { setConfirming(true); setPublished(null); }}>Publish</Button></div>
      )}
      {loadError ? <ErrorState title="Releases could not be loaded" message={loadError} onRetry={() => { setLoadError(null); setReleases(null); setReload((n) => n + 1); }} />
        : releases === null ? <LoadingState label="Loading releases" />
          : releases.length === 0 ? <p className="text-130 text-muted-foreground">Not published yet.</p>
            : (
              <DataTable caption="Releases" columns={[
                { key: 'number', header: 'Release', align: 'right' }, { key: 'publishedAt', header: 'Published' },
                { key: 'publishedBy', header: 'By' }, { key: 'nodeCount', header: 'Nodes', align: 'right' }, { key: 'note', header: 'Note' },
              ]} rows={releases.map((r) => ({
                number: String(r.number), publishedAt: formatDateTime(r.publishedAt), publishedBy: r.publishedBy,
                nodeCount: formatInt(r.nodeCount), note: r.note ?? '',
              }))} />
            )}
    </section>
  );
}

function HierarchyForm({ catalog, model, hierarchy: h, onSaved, onCancel }: {
  catalog: CatalogDto; model: ModelDto; hierarchy?: HierarchyDto; onSaved: () => void; onCancel: () => void;
}) {
  const [code, setCode] = useState(h?.code ?? '');
  const [name, setName] = useState(h?.name ?? '');
  const [description, setDescription] = useState(h?.description ?? '');
  const [leaf, setLeaf] = useState(h?.leaf.entityCode ?? model.entities[0]?.code ?? '');
  const [steps, setSteps] = useState<string[]>(h?.steps.map((s) => s.attributeCode) ?? []);
  const { busy, run, fieldError, otherErrors } = useAction();

  const definition: HierarchyDefinition = { leaf: { modelCode: model.code, entityCode: leaf }, steps: steps.map((attributeCode) => ({ attributeCode })) };
  const { entities, preview, recursive } = chain(catalog, definition);
  const nextOptions = referenceAttrs(entities[steps.length]);
  const canAdd = steps.length < MAX_STEPS && nextOptions.length > 0 && !(steps.length > 0 && recursive);

  function submit(ev: FormEvent) {
    ev.preventDefault();
    void run(() => mdm('saveHierarchy', {
      modelCode: model.code, code: code.trim(), name: name.trim(), description: description.trim() || null, ...definition,
    }), onSaved);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 rounded-[var(--radius)] border border-border p-3">
      <div className="grid items-end gap-3 sm:grid-cols-2">
        <Field label="Code" error={fieldError('code')} hint={h ? 'Kept: saving replaces this hierarchy' : 'Becomes part of the publication table name'}>
          {(p) => <input {...p} readOnly={!!h} className={`${controlClass} font-monospace`} value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
        <Field label="Name" error={fieldError('name')}>
          {(p) => <input {...p} className={controlClass} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Description" error={fieldError('description')} className="sm:col-span-2">
          {(p) => <input {...p} maxLength={1000} className={controlClass} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <Field label="Leaf entity" error={fieldError('leaf')}>
          {(p) => (
            <select {...p} className={controlClass} value={leaf} onChange={(e) => { setLeaf(e.target.value); setSteps([]); }}>
              {model.entities.map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}
            </select>
          )}
        </Field>
      </div>
      {steps.map((s, i) => {
        const options = referenceAttrs(entities[i]);
        return (
          <Field key={i} label={`Level ${i + 2}`} hint={`A reference attribute of ${entities[i]?.name ?? 'the level below'}`}>
            {(p) => (
              <select {...p} className={controlClass} value={s} onChange={(e) => setSteps([...steps.slice(0, i), e.target.value])}>
                {options.map((a) => <option key={a.code} value={a.code}>{a.name} → {findEntity(catalog, a.reference!.modelCode, a.reference!.entityCode)?.name ?? a.reference!.entityCode}</option>)}
                {/* an attribute the catalog no longer shows keeps its value, so a save does not change it unseen */}
                {!options.some((a) => a.code === s) && <option value={s}>{s}</option>}
              </select>
            )}
          </Field>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={!canAdd} onClick={() => setSteps([...steps, nextOptions[0].code])}>Add level</Button>
        {steps.length > 0 && <Button variant="ghost" onClick={() => setSteps(steps.slice(0, -1))}>Remove top level</Button>}
      </div>
      <p className="text-130"><span className="text-muted-foreground">Levels, bottom up: </span><output>{preview}</output></p>
      <FormErrors errors={otherErrors(FORM_FIELDS)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy}>Save hierarchy</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
