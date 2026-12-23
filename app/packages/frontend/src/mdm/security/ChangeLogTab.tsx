import { useEffect, useState } from 'react';
import type { ModelVersionDto, SecurityLogEntry } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, DataTable, EmptyState, ErrorState, formatDateTime, LoadingState, Notice } from '@/ui';
import { ROLE_LABEL } from '../lifecycle';

const ACTION_LABEL: Record<SecurityLogEntry['action'], string> = {
  grant: 'Granted', update: 'Changed', revoke: 'Removed', fieldAccess: 'Field access',   owners: 'Owners', retention: 'Retention', jobs: 'Jobs', notifications: 'Notifications', attribute: 'Attribute', businessRule: 'Business rule', validate: 'Validate all', hierarchy: 'Hierarchy', lock: 'Locked', unlock: 'Unlocked', commit: 'Committed', entity: 'Entity settings',
};

/** What changed, in words where the shape is known. */
function describe(e: SecurityLogEntry): string {
  const v = (e.after ?? e.before) as Record<string, unknown> | unknown[] | null;
  if (Array.isArray(v)) return v.join(', ') || '(none)';
  if (e.action === 'entity' && v) {
    type Settings = { editMode?: string; scopeAttrs?: (string | null)[] };
    const before = e.before as Settings;
    const after = e.after as Settings;
    // Slot positions matter (grant scope values are positional): only trailing empty slots are dropped.
    const scope = (s: Settings) => {
      const slots = s.scopeAttrs ?? [];
      return slots.some(Boolean) ? slots.map((c) => c ?? '–').join(', ').replace(/(, –)+$/, '') : 'none';
    };
    return after.editMode ? `Edit mode: ${before.editMode} → ${after.editMode}` : `Row scope: ${scope(before)} → ${scope(after)}`;
  }
  if (e.action === 'retention' && v && Array.isArray(v.categories)) {
    return (v.categories as { category: string; count: number }[]).map((c) => `${c.category}: ${c.count} deleted`).join(', ') || 'No policies';
  }
  if (e.action === 'retention') {
    const c = (e.after ?? e.before) as { category: string };
    return e.after ? `${c.category}: keep ${String((e.after as { keepDays: number }).keepDays)} days` : `${c.category}: keep forever`;
  }
  if (e.action === 'commit' && v) {
    const c = v as unknown as ModelVersionDto;
    return `Version ${c.number}${c.label ? ` “${c.label}”` : ''}, ${c.releases.length} ${c.releases.length === 1 ? 'release' : 'releases'}`;
  }
  // lock logs the new lock; unlock logs the lock it ended
  if ((e.action === 'lock' || e.action === 'unlock') && v) return v.note ? `Note: ${String(v.note)}` : 'No note';
  if (v && typeof v.userEmail === 'string' && typeof v.role === 'string') return `${ROLE_LABEL[v.role as keyof typeof ROLE_LABEL] ?? v.role} for ${v.userEmail}`;
  if (v && typeof v.isSensitive === 'boolean') return `${String(v.attributeCode)}: ${v.isSensitive ? 'sensitive' : 'not sensitive'}`;
  if (v && typeof v.attributeCode === 'string') return `${v.attributeCode}, ${String(v.role)}: ${String(v.access ?? 'default')}`;
  return v === null ? '' : JSON.stringify(v);
}

/** The security change log of one model (or all models), newest first, 50 at a time. */
export function ChangeLogTab({ modelCode }: { modelCode: string | null }) {
  const [entries, setEntries] = useState<SecurityLogEntry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    let live = true;
    mdm('getSecurityLog', { modelCode }).then(
      (r) => { if (live) { setEntries(r.entries); setNext(r.next); setError(null); } },
      (e: unknown) => { if (live) fail(e); },
    );
    return () => { live = false; };
  }, [modelCode, reloads]);

  function more(after: number, keep: SecurityLogEntry[]) {
    setBusy(true);
    setMoreError(null);
    // A failed next page keeps what is loaded; only the first load replaces the tab with an error.
    mdm('getSecurityLog', { modelCode, after }).then(
      (r) => { setEntries([...keep, ...r.entries]); setNext(r.next); },
      (e: unknown) => setMoreError(e instanceof Error ? e.message : String(e)),
    ).finally(() => setBusy(false));
  }

  if (error) return <ErrorState title="The change log could not load." message={error} onRetry={() => setReloads((n) => n + 1)} />;
  if (!entries) return <LoadingState label="Loading change log…" />;
  if (entries.length === 0) return <EmptyState title="No security changes yet" />;
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto border-y border-border">
        <DataTable caption="Security change log" columns={[
          { key: 'at', header: 'When' }, { key: 'by', header: 'By' }, { key: 'action', header: 'Action' },
          { key: 'where', header: 'Where' }, { key: 'what', header: 'Change' },
        ]} rows={entries.map((e) => ({
          at: formatDateTime(e.at), by: e.byEmail, action: ACTION_LABEL[e.action],
          where: <span className="font-monospace text-200">{e.entityCode ? `${e.modelCode}.${e.entityCode}` : e.modelCode ?? 'All models'}</span>,
          what: describe(e),
        }))} />
      </div>
      {moreError && <Notice tone="danger"><p>{moreError}</p></Notice>}
      {next !== null && <div><Button variant="secondary" size="sm" busy={busy} onClick={() => more(next, entries)}>Load more</Button></div>}
    </div>
  );
}
