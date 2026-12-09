import { useEffect, useState } from 'react';
import type { EntityDto, FieldError, ReleaseDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, DataTable, Dialog, ErrorState, Field, formatDateTime, formatInt, FormErrors, LoadingState, Notice } from '@/ui';

const MAX_NOTE = 500;

/**
 * An entity's publication releases (B-26), newest first. Administrators publish the active members as the next
 * release; analytics reads it from the publication table in the Lakehouse.
 */
export function ReleasePanel({ modelCode, entity }: { modelCode: string; entity: EntityDto }) {
  const [releases, setReleases] = useState<ReleaseDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [published, setPublished] = useState<ReleaseDto | null>(null);
  const [reload, setReload] = useState(0);
  const ref = { modelCode, entityCode: entity.code };

  useEffect(() => {
    let live = true;
    mdm('listReleases', { modelCode, entityCode: entity.code }).then(
      (r) => { if (live) { setReleases(r); setLoadError(null); } },
      (e: unknown) => { if (live) setLoadError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [modelCode, entity.code, reload]);

  const publish = async () => {
    setBusy(true);
    setErrors([]);
    try {
      const trimmed = note.trim();
      const r = await mdm('publishEntity', { ...ref, ...(trimmed ? { note: trimmed } : {}) });
      if (!r.ok) { setErrors(r.errors); return; }
      setPublished(r.value);
      setConfirming(false);
      setNote('');
      setReload((n) => n + 1);
    } catch (e) {
      setErrors([{ field: null, code: 'invalid', message: e instanceof Error ? e.message : String(e) }]);
    } finally {
      setBusy(false);
    }
  };

  const noteError = errors.find((e) => e.field === 'note')?.message;
  const table = releases?.[0]?.table ?? published?.table;
  return (
    <section aria-label="Releases" className="flex flex-col gap-3">
      <p className="text-130 text-muted-foreground">
        A release is a snapshot of the active members for analytics. Sensitive fields are left out.
        {table && <> Table <code>{table}</code>.</>}
      </p>
      {published && <Notice tone="info">Release {published.number} published · {formatInt(published.memberCount)} {published.memberCount === 1 ? 'member' : 'members'}</Notice>}
      {entity.canAdmin && !confirming && (
        <div><Button size="sm" onClick={() => { setConfirming(true); setPublished(null); setErrors([]); }}>Publish</Button></div>
      )}
      {confirming && (
        <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-border p-3">
          <Field label="Note" hint="Optional, shown in the release list" error={noteError} capacity={{ used: note.length, max: MAX_NOTE }}>
            {(p) => <input {...p} className={controlClass} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <FormErrors errors={errors.filter((e) => e.field !== 'note')} />
          <div className="flex gap-2">
            <Button size="sm" busy={busy} onClick={() => void publish()}>Publish release</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setConfirming(false); setErrors([]); }}>Cancel</Button>
          </div>
        </div>
      )}
      {loadError ? <ErrorState title="Releases could not be loaded" message={loadError} onRetry={() => { setLoadError(null); setReleases(null); setReload((n) => n + 1); }} />
        : releases === null ? <LoadingState label="Loading releases" />
          : releases.length === 0 ? <p className="text-130 text-muted-foreground">Not published yet.</p>
            : (
              <DataTable caption="Releases" columns={[
                { key: 'number', header: 'Release', align: 'right' }, { key: 'publishedAt', header: 'Published' },
                { key: 'publishedBy', header: 'By' }, { key: 'memberCount', header: 'Members', align: 'right' }, { key: 'note', header: 'Note' },
              ]} rows={releases.map((r) => ({
                number: String(r.number), publishedAt: formatDateTime(r.publishedAt), publishedBy: r.publishedBy,
                memberCount: formatInt(r.memberCount), note: r.note ?? '',
              }))} />
            )}
    </section>
  );
}

/** Toolbar button that opens the entity's releases. */
export function ReleasesButton({ modelCode, entity, disabled }: { modelCode: string; entity: EntityDto; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>Releases</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Releases of ${entity.name}`} wide
        footer={<Button variant="ghost" onClick={() => setOpen(false)}>Close</Button>}>
        {open && <ReleasePanel modelCode={modelCode} entity={entity} />}
      </Dialog>
    </>
  );
}
