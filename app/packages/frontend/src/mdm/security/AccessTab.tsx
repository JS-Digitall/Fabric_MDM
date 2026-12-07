import { useEffect, useState } from 'react';
import type { AccessGrant, EntityDto, FieldError, ModelDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, DataTable, EmptyState, ErrorState, formatDateTime, FormErrors, InlineConfirm, LoadingState } from '@/ui';
import { ROLE_LABEL } from '../lifecycle';
import { formatRoute } from '../route';
import { GrantDialog } from './GrantDialog';

const link = 'text-brand-foreground underline-offset-2 hover:underline';

/** Who has access here: own assignments (editable) and those inherited from the model or all models. `global`: caller administers all models. */
export function AccessTab({ model, entity, global }: { model: ModelDto | null; entity: EntityDto | null; global: boolean }) {
  const modelCode = model?.code ?? null;
  const entityCode = entity?.code ?? null;
  const [rows, setRows] = useState<AccessGrant[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [editing, setEditing] = useState<{ grant?: AccessGrant } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeErrors, setRemoveErrors] = useState<FieldError[]>([]);
  const reload = () => setReloads((n) => n + 1);

  useEffect(() => {
    let live = true;
    mdm('listAccess', { modelCode, entityCode }).then(
      (r) => { if (live) { setRows(r); setError(null); } },
      (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [modelCode, entityCode, reloads]);

  async function remove(id: string) {
    setRemoving(id);
    setRemoveErrors([]);
    try {
      const r = await mdm('revokeAccess', { id });
      if (r.ok) reload(); else setRemoveErrors(r.errors);
    } catch (e) {
      setRemoveErrors([{ field: null, code: 'invalid', message: e instanceof Error ? e.message : String(e) }]);
    } finally {
      setRemoving(null);
    }
  }

  const dimName = (i: number) => {
    const code = entity?.scopeAttrs[i];
    return entity?.attributes.find((a) => a.code.toLowerCase() === code?.toLowerCase())?.name ?? code ?? `Scope ${i + 1}`;
  };
  const scopeText = (g: AccessGrant) => g.scopes.flatMap((s, i) => (s === null ? [] : [`${dimName(i)} = ${s}`])).join(', ') || 'All rows';
  // Link only to a source the caller can administer; otherwise just name it.
  const source = (g: AccessGrant) => {
    const [text, canOpen] = g.modelCode ? [`${model?.name ?? g.modelCode} (whole model)`, !!model?.canAdmin] : ['(all models)', global];
    return canOpen ? <a className={link} href={formatRoute({ view: 'security', model: g.modelCode, entity: null })}>{text}</a> : <span>{text}</span>;
  };

  if (error) return <ErrorState title="Access could not load." message={error} onRetry={reload} />;
  if (!rows) return <LoadingState label="Loading access…" />;
  return (
    <div className="flex flex-col gap-3">
      <div><Button onClick={() => setEditing({})}>Grant access</Button></div>
      <FormErrors errors={removeErrors} />
      {rows.length === 0 ? <EmptyState title="No access granted here yet" /> : (
        <div className="overflow-x-auto border-y border-border">
          <DataTable caption="Access" columns={[
            { key: 'who', header: 'Person' }, { key: 'role', header: 'Role' }, { key: 'scope', header: 'Scope' },
            { key: 'granted', header: 'Granted' }, { key: 'actions', header: 'Actions' },
          ]} rows={rows.map((g) => ({
            who: g.userEmail,
            role: ROLE_LABEL[g.role],
            scope: scopeText(g),
            granted: <span className="text-muted-foreground">{[g.grantedBy, g.grantedAt && formatDateTime(g.grantedAt)].filter(Boolean).join(' · ') || '—'}</span>,
            actions: g.inherited ? (
              <span className="flex flex-wrap items-center gap-2 text-200">
                <span className="rounded-[var(--radius)] border border-border px-1.5 text-muted-foreground">Inherited</span>
                <span>from {source(g)}</span>
              </span>
            ) : (
              <span className="flex items-center gap-2">
                <Button variant="secondary" size="sm" aria-label={`Edit access of ${g.userEmail}`} onClick={() => setEditing({ grant: g })}>Edit</Button>
                <InlineConfirm label="Remove" question="Remove access?" confirmLabel="Remove" busy={removing === g.id} onConfirm={() => void remove(g.id)} />
              </span>
            ),
          }))} />
        </div>
      )}
      {editing && (
        <GrantDialog modelCode={modelCode} entity={entity} grant={editing.grant}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />
      )}
    </div>
  );
}
