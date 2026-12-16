import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CatalogDto, ChangeRequestSummary, ChangeState } from '@rayfin-app/shared';
import { mdm, type MdmInput } from '@/lib/mdm';
import {
  Button, controlClass, DataTable, Dialog, EmptyState, ErrorState, Field, FormErrors, formatDateTime, LoadingState, Notice, PageHeader,
} from '@/ui';
import { lockReason, useAction } from '../form';
import { KIND_LABEL, REASON_REQUIRED, STALE_TEXT, STATE_LABEL } from '../lifecycle';
import { formatRoute } from '../route';

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
/** "2 hours ago", with the exact time on hover. */
export function Age({ iso }: { iso: string }) {
  const [now] = useState(Date.now); // fixed at mount: render stays pure
  const s = (new Date(iso).getTime() - now) / 1000;
  const unit = ([['day', 86400], ['hour', 3600], ['minute', 60]] as const).find(([, n]) => Math.abs(s) >= n);
  return <time dateTime={iso} title={formatDateTime(iso)}>{unit ? rtf.format(Math.round(s / unit[1]), unit[0]) : 'just now'}</time>;
}

/** State as a word, plus a stale marker (icon and text) on a pending request whose member moved on. */
export function RequestState({ r }: { r: ChangeRequestSummary }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <span className="font-semibold">{STATE_LABEL[r.state]}</span>
      {r.stale && r.state === 'pending' && (
        <span title={STALE_TEXT} className="inline-flex items-center gap-1 text-status-draft"><AlertTriangle aria-hidden className="size-3.5" />Stale</span>
      )}
    </span>
  );
}

type Tab = 'toDecide' | 'mine';

/** "Waiting for me" (decide, one by one or in bulk) and "My requests". */
export function RequestInbox({ catalog, tab, onDecided }: { catalog: CatalogDto; tab: Tab; onDecided?: () => void }) {
  const [entity, setEntity] = useState(''); // "model/entity", or '' for all
  const [state, setState] = useState<ChangeState | ''>('');
  const [list, setList] = useState<{ rows: ChangeRequestSummary[]; next: string | null; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [reloads, setReloads] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [failures, setFailures] = useState<string[]>([]);
  const [rejecting, setRejecting] = useState(false);
  const [rejectCount, setRejectCount] = useState(0); // fixed while the dialog is open: the reload empties the selection
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const { busy, run, errors, fieldError, otherErrors } = useAction();
  const formId = useId();

  const [modelCode, entityCode] = entity.split('/');
  const input: MdmInput<'listChangeRequests'> = {
    view: tab, ...(tab === 'mine' && state ? { state } : {}), ...(entity ? { modelCode, entityCode } : {}),
  };
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const listing = useRef(0); // bumped per list load: a Load more answer from an older list is dropped
  useEffect(() => {
    let live = true;
    listing.current += 1;
    mdm('listChangeRequests', input).then(
      (r) => { if (live) { setList({ rows: r.rows, next: r.nextCursor, total: r.total }); setError(null); setSelected(new Set()); } },
      (e: unknown) => { if (live) fail(e); },
    );
    return () => { live = false; };
  }, [tab, entity, state, reloads]); // eslint-disable-line react-hooks/exhaustive-deps -- input derives from these

  function loadMore(after: string, keep: ChangeRequestSummary[]) {
    const mine = listing.current;
    setMore(true);
    mdm('listChangeRequests', { ...input, after }).then(
      (r) => { if (listing.current === mine) setList({ rows: [...keep, ...r.rows], next: r.nextCursor, total: r.total }); },
      (e: unknown) => { if (listing.current === mine) fail(e); },
    ).finally(() => setMore(false));
  }

  const toggle = (ids: string[], on: boolean) => setSelected((cur) => {
    const n = new Set(cur);
    for (const id of ids) if (on) n.add(id); else n.delete(id);
    return n;
  });

  function decide(decision: 'approve' | 'reject', comment?: string) {
    const rows = list?.rows.filter((r) => selected.has(r.id)) ?? [];
    setFailures([]);
    void run(() => mdm('decideChangeRequests', {
      items: rows.map((r) => ({ id: r.id, expectedRevision: r.revision })), decision, ...(comment ? { comment } : {}),
    }), (results) => {
      const code = (id: string) => rows.find((r) => r.id === id)?.code ?? id;
      setFailures(results.flatMap((x) => (x.ok ? [] : [`${code(x.id)}: ${x.errors.map((e) => e.message).join(' ')}`])));
      setRejecting(false);
      setReason('');
      setReloads((n) => n + 1);
      onDecided?.();
    });
  }

  function reject(ev: FormEvent) {
    ev.preventDefault();
    if (!reason.trim()) { setReasonError(REASON_REQUIRED); return; }
    setReasonError(undefined);
    decide('reject', reason.trim());
  }

  const entities = catalog.models.flatMap((m) => m.entities.map((e) => ({ value: `${m.code}/${e.code}`, label: `${m.name} / ${e.name}` })));
  const entityName = (r: ChangeRequestSummary) =>
    catalog.models.find((m) => m.code === r.modelCode)?.entities.find((e) => e.code === r.entityCode)?.name ?? r.entityCode;
  const deciding = tab === 'toDecide';
  const tabLink = 'border-b-2 border-transparent px-1 pb-1.5 text-130 hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-semibold';

  const rows = list?.rows ?? [];
  // Approving waits on a locked model; rejecting stays allowed.
  const lockedOut = catalog.models.filter((m) => lockReason(m) && rows.some((r) => selected.has(r.id) && r.modelCode === m.code))
    .map((m) => `${m.name}: ${lockReason(m)}. Approving waits until the model is unlocked.`);
  // Rows from one grid save, on this page: the shortcut sits on the first of them.
  const batchOf = (r: ChangeRequestSummary) => rows.filter((x) => x.batchId === r.batchId).map((x) => x.id);
  const firstOfBatch = (r: ChangeRequestSummary, i: number) => r.batchId !== null && rows.findIndex((x) => x.batchId === r.batchId) === i;
  return (
    <div className="flex max-w-6xl flex-col gap-4">
      <PageHeader title="Change requests" meta={list && `${list.total} ${list.total === 1 ? 'request' : 'requests'}`} />
      <nav aria-label="Change request lists" className="flex gap-4 border-b border-border text-muted-foreground">
        {(['toDecide', 'mine'] as const).map((t) => (
          <a key={t} href={formatRoute({ view: 'requests', tab: t })} aria-current={t === tab ? 'page' : undefined} className={tabLink}>
            {t === 'toDecide' ? 'Waiting for me' : 'My requests'}
          </a>
        ))}
      </nav>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Entity" className="w-64">
          {(p) => (
            <select {...p} className={controlClass} value={entity} onChange={(e) => setEntity(e.target.value)}>
              <option value="">All entities</option>
              {entities.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
            </select>
          )}
        </Field>
        {!deciding && (
          <Field label="State" className="w-44">
            {(p) => (
              <select {...p} className={controlClass} value={state} onChange={(e) => setState(e.target.value as ChangeState | '')}>
                <option value="">Any state</option>
                {(Object.keys(STATE_LABEL) as ChangeState[]).map((s) => <option key={s} value={s}>{STATE_LABEL[s]}</option>)}
              </select>
            )}
          </Field>
        )}
        {deciding && rows.length > 0 && (
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" disabled={selected.size === 0} onClick={() => { setReasonError(undefined); setRejectCount(selected.size); setRejecting(true); }}>Reject selected</Button>
            <Button disabled={selected.size === 0 || lockedOut.length > 0} busy={busy && !rejecting} onClick={() => decide('approve')}>Approve selected</Button>
          </div>
        )}
      </div>
      {lockedOut.length > 0 && <Notice tone="info">{lockedOut.map((t) => <p key={t}>{t}</p>)}</Notice>}

      {error && <ErrorState title="The change requests could not load." message={error} onRetry={() => setReloads((n) => n + 1)} />}
      {!error && !list && <LoadingState label="Loading change requests…" />}
      {!error && list && rows.length === 0 && <EmptyState title={deciding ? 'Nothing is waiting for you' : 'No requests here'} />}
      {!error && rows.length > 0 && (
        <div className="overflow-x-auto border-y border-border">
          <DataTable caption={deciding ? 'Change requests waiting for me' : 'My change requests'} columns={[
            ...(deciding ? [{ key: 'pick', header: 'Select' }] : []),
            { key: 'member', header: 'Member' }, { key: 'entity', header: 'Entity' }, { key: 'kind', header: 'Kind' },
            { key: 'by', header: 'Requested by' }, { key: 'age', header: 'Age' }, { key: 'state', header: 'State' },
          ]} rows={rows.map((r, i) => ({
            pick: <input type="checkbox" aria-label={`Select ${r.code}`} checked={selected.has(r.id)} onChange={(e) => toggle([r.id], e.target.checked)} />,
            member: (
              <span className="flex flex-wrap items-center gap-x-2">
                <a href={formatRoute({ view: 'request', id: r.id })} className="font-semibold text-primary hover:underline">{r.code}</a>
                {deciding && firstOfBatch(r, i) && batchOf(r).length > 1 && (
                  <button type="button" className="text-200 text-muted-foreground underline hover:text-foreground" onClick={() => toggle(batchOf(r), true)}>
                    {batchOf(r).length} from one save · select all
                  </button>
                )}
              </span>
            ),
            entity: entityName(r), kind: KIND_LABEL[r.kind], by: r.requestedBy, age: <Age iso={r.requestedAt} />, state: <RequestState r={r} />,
          }))} />
        </div>
      )}
      {failures.length > 0 && (
        <Notice tone="danger">
          <p className="font-semibold">Not decided:</p>
          <ul>{failures.map((f) => <li key={f}>{f}</li>)}</ul>
        </Notice>
      )}
      {!rejecting && <FormErrors errors={errors} />}
      {list?.next && <div><Button variant="secondary" size="sm" busy={more} onClick={() => loadMore(list.next!, rows)}>Load more</Button></div>}

      <Dialog open={rejecting} onClose={() => setRejecting(false)} title={`Reject ${rejectCount} ${rejectCount === 1 ? 'request' : 'requests'}`} footer={<>
        <Button variant="secondary" onClick={() => setRejecting(false)}>Cancel</Button>
        <Button type="submit" form={formId} busy={busy}>Reject</Button>
      </>}>
        <form id={formId} onSubmit={reject} noValidate className="flex flex-col gap-3">
          <Field label="Reason" required error={reasonError ?? fieldError('comment')} hint="Added to each request as a comment.">
            {(p) => <textarea {...p} rows={3} className={`${controlClass} h-auto py-1.5`} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <FormErrors errors={otherErrors(['comment'])} />
        </form>
      </Dialog>
    </div>
  );
}
