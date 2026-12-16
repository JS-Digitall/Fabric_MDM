import { useEffect, useId, useState, type FormEvent } from 'react';
import type { CatalogDto, ChangeRequestDetail, MemberStatus } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import {
  Button, controlClass, Dialog, ErrorState, Field, FormErrors, InlineConfirm, LoadingState, Notice, PageHeader, StatusBadge,
} from '@/ui';
import { lockReason, show, useAction } from '../form';
import { formatRoute } from '../route';
import { KIND_LABEL, REASON_REQUIRED, STALE_TEXT } from '../lifecycle';
import { Attachments } from './Attachments';
import { Age, RequestState } from './RequestInbox';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; detail: ChangeRequestDetail | null };

/** One change request: what it changes, its comments, and the actions the viewer may take. */
export function RequestDetail({ catalog, id, onDecided }: { catalog: CatalogDto; id: string; onDecided?: () => void }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [reloads, setReloads] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [comment, setComment] = useState('');
  const action = useAction();
  const talk = useAction();
  const formId = useId();

  useEffect(() => {
    let live = true;
    mdm('getChangeRequest', { id }).then(
      (detail) => { if (live) setLoad({ state: 'ready', detail }); },
      (e: unknown) => { if (live) setLoad({ state: 'error', message: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { live = false; };
  }, [id, reloads]);
  const reload = () => setReloads((n) => n + 1);

  if (load.state === 'loading') return <LoadingState label="Loading change request…" />;
  if (load.state === 'error') return <ErrorState title="The change request could not load." message={load.message} onRetry={reload} />;
  const d = load.detail;
  if (!d) return <Notice tone="info">This request doesn&apos;t exist or you can&apos;t see it</Notice>;

  const model = catalog.models.find((m) => m.code === d.modelCode);
  const entity = model?.entities.find((e) => e.code === d.entityCode);
  const locked = lockReason(model); // rejecting stays allowed while locked
  const attrs = [...(entity?.attributes ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
  const fields = ['name', 'status', ...attrs.map((a) => a.code), ...Object.keys(d.proposed.values).filter((k) => !attrs.some((a) => a.code === k))];
  const shown = showAll ? fields : fields.filter((f) => d.changedFields.includes(f));

  const label = (f: string) => (f === 'name' ? 'Name' : f === 'status' ? 'Status' : attrs.find((a) => a.code === f)?.name ?? f);
  const cell = (f: string, side: 'current' | 'proposed') => {
    const row = side === 'current' ? d.current : d.proposed;
    if (!row) return '—'; // a create has no current member
    const changed = d.changedFields.includes(f);
    if (row.masked.includes(f)) return side === 'proposed' && changed ? 'changed (hidden)' : '(hidden)';
    if (f === 'status') return <StatusBadge status={row.status as MemberStatus} />;
    return show(f === 'name' ? row.name : row.values[f], attrs.find((a) => a.code === f));
  };

  // Reload after a failure too (kept errors stay shown): a conflict means the request moved on, so a retry needs its new revision.
  const decide = (decision: 'approve' | 'reject', c?: string) => void action.run(
    () => mdm('decideChangeRequest', { id: d.id, expectedRevision: d.revision, decision, ...(c ? { comment: c } : {}) }),
    () => { setRejecting(false); setReason(''); onDecided?.(); },
  ).then(reload);
  const reject = (ev: FormEvent) => {
    ev.preventDefault();
    if (!reason.trim()) { setReasonError(REASON_REQUIRED); return; }
    setReasonError(undefined);
    decide('reject', reason.trim());
  };
  const addComment = (ev: FormEvent) => {
    ev.preventDefault();
    void talk.run(() => mdm('addChangeRequestComment', { id: d.id, body: comment }), () => { setComment(''); reload(); });
  };
  const edit = () => {
    window.location.hash = formatRoute(d.kind === 'create'
      ? { view: 'newMember', model: d.modelCode, entity: d.entityCode, request: d.id }
      : { view: 'member', model: d.modelCode, entity: d.entityCode, code: d.code });
  };

  const pending = d.state === 'pending';
  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <PageHeader title={`${entity?.name ?? d.entityCode} ${d.code}`}
        meta={<span className="inline-flex flex-wrap items-center gap-x-1.5">
          {KIND_LABEL[d.kind]}{d.restoredFrom ? ` · Rollback to version ${d.restoredFrom}` : null} · <RequestState r={d} /> · requested by {d.requestedBy} · <Age iso={d.requestedAt} />
          {d.decidedBy && <> · decided by {d.decidedBy}</>}
        </span>}
        actions={<>
          {d.canEdit && <InlineConfirm label="Withdraw" question="Withdraw this request?" confirmLabel="Withdraw request" busy={action.busy}
            onConfirm={() => void action.run(() => mdm('withdrawChangeRequest', { id: d.id, expectedRevision: d.revision }), () => {}).then(reload)} />}
          {d.canEdit && <Button variant="secondary" onClick={edit}>Edit</Button>}
          {d.canDecide && <Button variant="secondary" onClick={() => { setReasonError(undefined); setRejecting(true); }}>Reject</Button>}
          {d.canDecide && <Button busy={action.busy && !rejecting} disabled={!!locked} onClick={() => decide('approve')}>Approve</Button>}
        </>} />
      {d.canDecide && locked && <Notice tone="info">{locked}. Approving waits until the model is unlocked.</Notice>}
      {d.stale && pending && <Notice tone="warning">{STALE_TEXT}</Notice>}
      {!rejecting && <FormErrors errors={action.errors} />}

      <section className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <h3 className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">Changes</h3>
          <label className="ml-auto flex items-center gap-2 text-130">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />Show all fields
          </label>
        </div>
        <div className="overflow-x-auto border-y border-border">
          <table className="tabular w-full border-collapse text-130">
            <caption className="sr-only">Proposed changes</caption>
            <thead>
              <tr className="border-b border-border bg-muted text-left text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                <th scope="col" className="px-3 py-2">Field</th><th scope="col" className="px-3 py-2">{pending ? 'Current' : 'Now'}</th><th scope="col" className="px-3 py-2">Proposed</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((f) => {
                const changed = d.changedFields.includes(f);
                return (
                  <tr key={f} className="border-b border-border/70 last:border-0">
                    <th scope="row" className="px-3 py-1.5 text-left font-normal text-muted-foreground">{label(f)}</th>
                    <td className="px-3 py-1.5">{cell(f, 'current')}</td>
                    <td className="px-3 py-1.5">
                      <span className={changed ? 'font-semibold' : undefined}>{cell(f, 'proposed')}</span>
                      {changed && !d.proposed.masked.includes(f) && <span className="ml-2 text-200 text-muted-foreground"><span aria-hidden>● </span>changed</span>}
                    </td>
                  </tr>
                );
              })}
              {shown.length === 0 && <tr><td colSpan={3} className="px-3 py-1.5 text-muted-foreground">No field changes</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">Comments</h3>
        {d.comments.length === 0 && <p className="text-130 text-muted-foreground">No comments yet</p>}
        <ul className="flex flex-col divide-y divide-border/70 border-y border-border">
          {d.comments.map((c) => (
            <li key={c.id} className="flex flex-col gap-0.5 px-3 py-2 text-130">
              <span className="text-200 text-muted-foreground">{c.author} · <Age iso={c.createdAt} /></span>
              <p className="whitespace-pre-wrap">{c.body}</p>
            </li>
          ))}
        </ul>
        {pending && (
          <form onSubmit={addComment} noValidate className="flex items-end gap-2">
            <Field label="Add a comment" className="flex-1" error={talk.fieldError('body')}>
              {(p) => <textarea {...p} rows={2} maxLength={4000} className={`${controlClass} h-auto py-1.5`} value={comment} onChange={(e) => setComment(e.target.value)} />}
            </Field>
            <Button type="submit" variant="secondary" busy={talk.busy} disabled={!comment.trim()}>Comment</Button>
          </form>
        )}
        <FormErrors errors={talk.otherErrors(['body'])} />
      </section>

      <Attachments requestId={d.id} files={d.attachments} open={pending} me={catalog.caller.email} onChanged={reload} />

      <Dialog open={rejecting} onClose={() => setRejecting(false)} title="Reject request" footer={<>
        <Button variant="secondary" onClick={() => setRejecting(false)}>Cancel</Button>
        <Button type="submit" form={formId} busy={action.busy}>Reject</Button>
      </>}>
        <form id={formId} onSubmit={reject} noValidate className="flex flex-col gap-3">
          <Field label="Reason" required error={reasonError ?? action.fieldError('comment')}>
            {(p) => <textarea {...p} rows={3} className={`${controlClass} h-auto py-1.5`} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <FormErrors errors={action.otherErrors(['comment'])} />
        </form>
      </Dialog>
    </div>
  );
}
