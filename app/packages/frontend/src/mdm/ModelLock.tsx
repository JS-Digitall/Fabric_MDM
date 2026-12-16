import { useEffect, useState } from 'react';
import type { ModelDto, ModelVersionDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, DataTable, Dialog, ErrorState, Field, formatDateTime, FormErrors, LoadingState, Notice } from '@/ui';
import { useAction } from './form';

const MAX_NOTE = 500;
const MAX_LABEL = 200;

/** Lock, unlock and commit a model (model administrators), and its committed versions (everyone who sees the model). */
export function ModelLock({ model, onChanged }: { model: ModelDto; onChanged: () => void }) {
  const [versions, setVersions] = useState<ModelVersionDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [note, setNote] = useState('');
  const [committing, setCommitting] = useState(false);
  const [label, setLabel] = useState('');
  const lock = useAction();
  const commit = useAction();

  useEffect(() => {
    let live = true;
    mdm('listModelVersions', { modelCode: model.code }).then(
      (r) => { if (live) { setVersions(r); setLoadError(null); } },
      (e: unknown) => { if (live) setLoadError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [model.code, reload]);

  const doLock = () => {
    const n = note.trim();
    void lock.run(() => mdm('lockModel', { modelCode: model.code, ...(n ? { note: n } : {}) }), () => { setNote(''); onChanged(); });
  };
  const doCommit = () => {
    const l = label.trim();
    void commit.run(() => mdm('commitModel', { modelCode: model.code, ...(l ? { label: l } : {}) }), () => {
      setCommitting(false); setLabel(''); setReload((n) => n + 1); onChanged();
    });
  };
  const closeCommit = () => { setCommitting(false); commit.clear(); };
  const refusals = commit.otherErrors(['label']);

  return (
    <section aria-labelledby={`versions-${model.code}`} className="flex flex-col gap-3 rounded-[var(--radius)] border border-border bg-card p-4">
      <h3 id={`versions-${model.code}`} className="text-400 font-semibold">Lock and versions</h3>
      <p className="text-200 text-muted-foreground">
        At period end, lock the model so only model administrators can change members, validate all, fix what it finds, then commit:
        every entity and hierarchy is published as one numbered version and the model is unlocked.
      </p>
      {model.canAdmin && (model.lock ? (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => { setCommitting(true); commit.clear(); }}>Commit</Button>
          <Button variant="secondary" busy={lock.busy} onClick={() => void lock.run(() => mdm('unlockModel', { modelCode: model.code }), onChanged)}>Unlock</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Lock note" hint="Optional, shown in the banner" error={lock.fieldError('note')} capacity={{ used: note.length, max: MAX_NOTE }} className="min-w-64 flex-1">
            {(p) => <input {...p} className={controlClass} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <Button busy={lock.busy} onClick={doLock}>Lock</Button>
        </div>
      ))}
      <FormErrors errors={lock.otherErrors(['note'])} />

      {loadError ? <ErrorState title="Versions could not be loaded" message={loadError} onRetry={() => { setLoadError(null); setVersions(null); setReload((n) => n + 1); }} />
        : versions === null ? <LoadingState label="Loading versions" />
          : versions.length === 0 ? <p className="text-130 text-muted-foreground">No versions committed yet.</p>
            : (
              <div className="overflow-x-auto border-y border-border">
                <DataTable caption="Model versions" columns={[
                  { key: 'number', header: 'Version', align: 'right' }, { key: 'label', header: 'Label' },
                  { key: 'by', header: 'Committed by' }, { key: 'at', header: 'Committed' },
                ]} rows={versions.map((v) => ({ number: String(v.number), label: v.label ?? '', by: v.committedBy, at: formatDateTime(v.committedAt) }))} />
              </div>
            )}

      <Dialog open={committing} onClose={closeCommit} title={`Commit ${model.name}`} footer={<>
        <Button variant="ghost" disabled={commit.busy} onClick={closeCommit}>Cancel</Button>
        <Button busy={commit.busy} onClick={doCommit}>Commit version</Button>
      </>}>
        <div className="flex flex-col gap-3">
          <p>Publishes every entity and hierarchy of {model.name} as one version, then unlocks the model.</p>
          <Field label="Label" hint="Optional, e.g. November close" error={commit.fieldError('label')} capacity={{ used: label.length, max: MAX_LABEL }}>
            {(p) => <input {...p} className={controlClass} value={label} onChange={(e) => setLabel(e.target.value)} />}
          </Field>
          {refusals.length > 0 && (
            <Notice tone="danger">
              <p className="font-semibold">The model cannot be committed yet:</p>
              <ul className="list-disc pl-5">{refusals.map((e, i) => <li key={i}>{e.message}</li>)}</ul>
            </Notice>
          )}
        </div>
      </Dialog>
    </section>
  );
}
