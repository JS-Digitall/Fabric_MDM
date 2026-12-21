import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { AttributeDto, CatalogDto, ChangeRequestDetail, HistoryEntry, MemberRow, MemberStatus, MemberValue } from '@rayfin-app/shared';
import { X } from 'lucide-react';
import { mdm } from '@/lib/mdm';
import {
  Button, changedFields, controlClass, EmptyState, ErrorState, Field, FormErrors, formatDateTime, InlineConfirm, LoadingState, MaskedValue,
  Notice, RevisionTable, StageStrip, StatusBadge, TitleBlock,
} from '@/ui';
import { issueText, lockReason, show, useAction, writableValues } from './form';
import { DuplicateNotice } from './DuplicateNotice';
import { MOVE_LABEL, STATUS_LABEL, TRANSITIONS } from './lifecycle';
import { formatRoute } from './route';
import { ValueInput, type RefOption } from './valueInput';

type Form = { code: string; name: string; values: Record<string, MemberValue> };
type Load = { state: 'loading' } | { state: 'missing' } | { state: 'error'; message: string } | { state: 'ready'; member: MemberRow | null; history: HistoryEntry[] };

// An unticked Yes/No means No, so a new member starts at false rather than empty.
const defaultOf = (a: AttributeDto): MemberValue => a.dataType === 'bool' ? a.defaultValue === 'true' : a.defaultValue;
const fromRequest = (d: ChangeRequestDetail): Form => ({ code: d.code, name: d.proposed.name ?? '', values: { ...d.proposed.values } });
const linkClass = 'font-semibold text-brand-foreground underline-offset-2 hover:underline';
const CONFLICT = 'Someone else changed this member. Reload to see their version.';
// Stored and snapshot values can differ in form only: decimals in trailing zeros, dates in a time part (as the server compares).
const canonical = (a: AttributeDto, v: MemberValue | undefined) =>
  v === null || v === undefined ? null : a.dataType === 'decimal' ? String(v).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
    : a.dataType === 'date' ? String(v).slice(0, 10) : v;

/**
 * Create (no `code`) or view/edit one member: values, lifecycle moves and history.
 * On an approval entity every change is submitted as a change request; the requester edits their own open request here.
 */
export function MemberDetail({ catalog, modelCode, entityCode, code, request, showBack = true, heldNavigation, onDirtyChange, onDiscard, onSaved, onCreated }: {
  catalog: CatalogDto; modelCode: string; entityCode: string; code?: string;
  /** With no `code`: the open create request to edit. */
  request?: string;
  /** Show the link back to the list (when the list is not beside the detail). */
  showBack?: boolean;
  /** Navigation was held because of unsaved edits: ask to save or discard. */
  heldNavigation?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /** Unsaved edits were thrown away (after a held navigation). */
  onDiscard?: () => void;
  /** An existing member was saved or moved; gets the new row. */
  onSaved?: (m: MemberRow) => void;
  /** A new member was created (or its create request submitted); called before navigating to it. */
  onCreated?: () => void;
}) {
  const model = catalog.models.find((m) => m.code === modelCode);
  const entity = model?.entities.find((e) => e.code === entityCode);
  const attrs = [...(entity?.attributes ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
  const blank = (): Form => ({ code: '', name: '', values: Object.fromEntries(attrs.map((a) => [a.code, defaultOf(a)])) });

  const [load, setLoad] = useState<Load>(code === undefined ? { state: 'ready', member: null, history: [] } : { state: 'loading' });
  const [form, setForm] = useState<Form>(blank);
  const [reloads, setReloads] = useState(0);
  const [options, setOptions] = useState<Record<string, RefOption[]>>({});
  const [more, setMore] = useState<Record<string, boolean>>({}); // more than one page of choices: search instead of a list
  const searchSeq = useRef(0);
  const { busy, run, errors, clear, fieldError, otherErrors } = useAction();
  const formRef = useRef<HTMLFormElement>(null);
  const heldSave = useRef<HTMLButtonElement>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [created, setCreated] = useState<string>(); // a create request just submitted here
  const [req, setReq] = useState<ChangeRequestDetail | null>(null);
  const [reqError, setReqError] = useState<string | null>(null);
  const [reqReloads, setReqReloads] = useState(0);
  // The detail stays mounted between /new and /new/r/<id>: another request than the one just submitted starts clean.
  const [shownRequest, setShownRequest] = useState(request);
  const [restoring, setRestoring] = useState<number | null>(null); // the version whose restore preview is open
  const [restoreRan, setRestoreRan] = useState(false); // the action errors come from the open preview, not an earlier action
  const revisionsHeading = useRef<HTMLHeadingElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusBack = useRef<number | null>(null); // the version whose Restore trigger takes focus back after Cancel
  if (request !== shownRequest) {
    setShownRequest(request);
    if (!request || request !== created) { setCreated(undefined); setSaved(null); setForm(blank()); }
  }

  const fromMember = (m: MemberRow): Form => ({ code: m.code, name: m.name ?? '', values: { ...m.values } });
  const stored = load.state === 'ready' ? load.member : null;
  const pending = stored?.pending;
  // The request to show: a create request (route or just submitted), else the member's open one.
  const requestId = request ?? created ?? pending?.requestId ?? null;
  // Only the requester's own request is loaded, to edit it.
  const ownId = request ?? created ?? (pending?.mine ? pending.requestId : null);
  const own = req && req.id === ownId ? req : null;
  // Unsaved edits: differ from the open own request, the stored member, or a new member's defaults.
  const base = own ? fromRequest(own) : stored ? fromMember(stored) : blank();
  // Not while the own request loads (just submitted): the form is read-only then, and must not hold navigation.
  const dirty = load.state === 'ready' && !(ownId && !own) && JSON.stringify(base) !== JSON.stringify({ ...form, values: { ...base.values, ...form.values } });
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // A held navigation or a failed save moves focus to what needs the steward next.
  const held = !!heldNavigation && dirty;
  useEffect(() => {
    if (!held) return;
    heldSave.current?.scrollIntoView?.({ block: 'nearest' });
    heldSave.current?.focus();
  }, [held]);
  useEffect(() => {
    // A failed restore shows its errors in the open preview and keeps focus there.
    if (!(restoring !== null && restoreRan) && errors.some((e) => e.field)) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    // Only a new set of errors moves focus, not closing the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errors]);

  useEffect(() => {
    if (code === undefined) return;
    let live = true;
    Promise.all([mdm('getMember', { modelCode, entityCode, code }), mdm('getMemberHistory', { modelCode, entityCode, code })]).then(
      ([member, history]) => {
        if (!live) return;
        if (!member) { setLoad({ state: 'missing' }); return; }
        setLoad({ state: 'ready', member, history });
        setForm({ code: member.code, name: member.name ?? '', values: { ...member.values } }); // same shape as fromMember
      },
      (e: unknown) => { if (live) setLoad({ state: 'error', message: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { live = false; };
  }, [modelCode, entityCode, code, reloads]);

  // Opening a member moves focus into it (Tab then reaches its first field); once per opened member.
  const ready = load.state === 'ready';
  const focused = useRef(false);
  useEffect(() => { if (ready && !focused.current) { focused.current = true; heading.current?.focus(); } }, [ready]);

  useEffect(() => {
    if (!ownId) return;
    let live = true;
    mdm('getChangeRequest', { id: ownId }).then(
      (got) => {
        if (!live) return;
        const d = got?.proposed ? got : null; // a malformed answer counts as missing rather than crashing the form
        setReq(d); setReqError(d ? null : 'The request is gone or you can no longer see it.');
        if (d) setForm(fromRequest(d));
      },
      (e: unknown) => { if (live) setReqError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [ownId, reqReloads]);

  const refAttrs = attrs.filter((a) => a.dataType === 'reference' && a.reference);
  const refKey = refAttrs.map((a) => `${a.code}=${a.reference!.modelCode}.${a.reference!.entityCode}`).join(',');
  useEffect(() => {
    let live = true;
    for (const a of refAttrs) {
      mdm('queryMembers', {
        ...a.reference!, filters: [{ field: 'status', op: 'ne', value: 'retired' }], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 500,
      }).then((p) => {
        if (!live) return;
        setOptions((o) => ({ ...o, [a.code]: p.rows.map((r) => ({ code: r.code, name: r.name })) }));
        setMore((m) => ({ ...m, [a.code]: p.nextCursor !== null }));
      }, () => {});
    }
    return () => { live = false; };
    // refKey captures refAttrs' identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refKey]);

  if (!model || !entity) return <p className="p-4 text-muted-foreground">No entity “{entityCode}”, or you have no access to it.</p>;
  const listHref = formatRoute({ view: 'entity', model: modelCode, entity: entityCode });
  const back = showBack
    ? <a href={listHref} className="text-200 font-semibold text-brand-foreground underline-offset-2 hover:underline">← Back to list</a>
    : <a href={listHref} aria-label="Close member" title="Close (Esc)"
        className="ml-auto inline-flex size-7 items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground"><X aria-hidden className="size-4" /></a>;
  if (load.state === 'loading') return <div className="p-4"><LoadingState label="Loading member…" /></div>;
  if (load.state === 'missing') return <div className="flex flex-col gap-2 p-4">{back}<EmptyState title={`No member “${code}” in ${entity.name}`}>It may not exist, or it is outside your scope.</EmptyState></div>;
  if (load.state === 'error') return <div className="p-4"><ErrorState title="The member could not load." message={load.message} onRetry={() => setReloads((n) => n + 1)} /></div>;

  const member = load.member;
  const approval = entity.editMode === 'approval';
  // The requester edits their open create or update request; a status request can only be withdrawn.
  const editing = !!own?.canEdit && own.kind !== 'status';
  const locked = lockReason(model);
  const readOnly = !!locked || member?.status === 'retired' || (approval ? !entity.canSubmit || ((!!ownId || !!pending) && !editing) : !entity.canWrite);
  const masked = member?.masked ?? own?.proposed.masked ?? [];
  const others = otherErrors(['code', 'name', ...attrs.map((a) => a.code)]);
  const conflict = others.some((e) => e.code === 'conflict');
  const moves = member && !readOnly && !own ? TRANSITIONS[member.status] : [];
  const canRestore = !locked && !!member && member.status !== 'retired' && !member.pending && (approval ? entity.canSubmit : entity.canWrite);
  const primary = editing ? 'Update request' : approval ? 'Submit for approval' : member ? 'Save' : 'Create member';

  function save(ev: FormEvent) {
    ev.preventDefault();
    setRestoring(null); // its errors would otherwise show in the preview
    if (readOnly) return; // Enter in a lone text field submits even with no Save button
    const name = form.name.trim() === '' ? null : form.name.trim();
    const values = writableValues(form.values, attrs, masked, member?.values);
    const common = { modelCode, entityCode, name, values, channel: 'ui' as const };
    // A request carries only what changes against the live member.
    const proposal = { ...(member && name === member.name ? {} : { name }), values };
    if (own) {
      void run(() => mdm('updateChangeRequest', { id: own.id, expectedRevision: own.revision, ...proposal }), () => {
        setSaved('Request updated');
        setReqReloads((n) => n + 1);
      });
    } else if (approval && !member) {
      void run(() => mdm('submitChangeRequest', { ...common, code: form.code.trim(), kind: 'create' }), (r) => {
        onCreated?.();
        setSaved('Submitted for approval');
        setCreated(r.id);
        window.location.hash = formatRoute({ view: 'newMember', model: modelCode, entity: entityCode, request: r.id });
      });
    } else if (approval && member) {
      void run(() => mdm('submitChangeRequest', { modelCode, entityCode, code: member.code, kind: 'update', baseVersion: member.version, ...proposal, channel: 'ui' }),
        (r) => applyPending(member, r.id));
    } else if (!member) {
      void run(() => mdm('createMember', { ...common, code: form.code.trim() }), (m) => {
        onCreated?.();
        window.location.hash = formatRoute({ view: 'member', model: modelCode, entity: entityCode, code: m.code });
      });
    } else {
      void run(() => mdm('updateMember', { ...common, code: member.code, expectedVersion: member.version }), (m) => applySaved(m, `Saved, version ${m.version}`));
    }
  }
  function move(status: MemberStatus) {
    if (!member) return;
    setRestoring(null);
    if (approval) {
      void run(() => mdm('submitChangeRequest', { modelCode, entityCode, code: member.code, kind: 'status', baseVersion: member.version, status, channel: 'ui' }),
        (r) => applyPending(member, r.id));
      return;
    }
    void run(() => mdm('setMemberStatus', { modelCode, entityCode, code: member.code, expectedVersion: member.version, status, channel: 'ui' }),
      (m) => applySaved(m, `Status is now ${STATUS_LABEL[m.status]}, version ${m.version}`));
  }
  // The member is unchanged until approval; it now has the caller's open request, which loads into the form.
  function applyPending(m: MemberRow, requestId: string) {
    const next = { ...m, pending: { requestId, mine: true } };
    setLoad((l) => (l.state === 'ready' ? { ...l, member: next } : l));
    setSaved('Submitted for approval');
    onSaved?.(next);
  }
  function withdraw() {
    if (!own) return;
    void run(() => mdm('withdrawChangeRequest', { id: own.id, expectedRevision: own.revision }), () => {
      if (!member) { window.location.hash = listHref; return; }
      const next = { ...member, pending: undefined };
      setReq(null);
      setLoad((l) => (l.state === 'ready' ? { ...l, member: next } : l));
      setForm(fromMember(member));
      setSaved('Request withdrawn');
      onSaved?.(next);
    });
  }
  function restore(toVersion: number) {
    if (!member) return;
    setRestoreRan(true);
    void run(() => mdm('rollbackMember', { modelCode, entityCode, code: member.code, toVersion, expectedVersion: member.version }), (r) => {
      setRestoring(null);
      if ('applied' in r) applySaved(r.applied, `Restored version ${toVersion}`);
      else applyPending(member, r.request.id);
      revisionsHeading.current?.focus(); // the trigger is gone; keep keyboard users in the history
    });
  }
  /**
   * `Field: current → restored` for each visible field the version would change: name first, then attributes in display order.
   * `fixed`: the caller can read but not write it, so the server would refuse the restore.
   */
  function restoreChanges(h: HistoryEntry): RestoreChange[] {
    if (!member) return [];
    const hidden = [...h.masked, ...member.masked];
    return [
      ...(h.name !== member.name ? [{ text: `Name: ${member.name ?? '—'} → ${h.name ?? '—'}`, fixed: false }] : []),
      ...attrs.filter((a) => !hidden.includes(a.code) && Object.hasOwn(h.values, a.code) && canonical(a, h.values[a.code]) !== canonical(a, member.values[a.code]))
        .map((a) => ({ text: `${a.name}: ${show(member.values[a.code], a)} → ${show(h.values[a.code], a)}`, fixed: a.access !== 'write' })),
    ];
  }

  // The returned row is the stored state: show it at once (no flash of stale "unsaved"), then refresh only the revisions.
  function applySaved(m: MemberRow, message: string) {
    setLoad((l) => (l.state === 'ready' ? { ...l, member: m } : l));
    setForm(fromMember(m));
    setSaved(message);
    onSaved?.(m);
    mdm('getMemberHistory', { modelCode, entityCode, code: m.code })
      .then((history) => setLoad((l) => (l.state === 'ready' ? { ...l, history } : l)), () => {});
  }

  const inPreview = restoring !== null && restoreRan;
  const failure = conflict ? (
    <Notice tone="danger" actions={<Button size="sm" variant="secondary" onClick={() => { setRestoring(null); (own ? setReqReloads : setReloads)((n) => n + 1); }}>Reload</Button>}>{CONFLICT}</Notice>
  ) : <FormErrors errors={inPreview ? errors : others} />; // in a restore preview, field errors too: the field may be out of view
  const fields = changedFields(load.history);
  return (
    <div className="@container flex flex-col">
      <div className="flex px-4 pt-3">{back}</div>
      <h2 ref={heading} tabIndex={-1} className="sr-only">{member ? member.name ?? member.code : `New ${entity.name.toLowerCase()}`}</h2>
      {member ? (
        <TitleBlock label="Member" cells={[
          { label: 'Name', value: member.name ?? '—', span: 2 },
          { label: 'Code', value: member.code },
          { label: 'Status', value: <StatusBadge status={member.status} /> },
          { label: 'Version', value: member.version },
          { label: 'Modified', value: <>{formatDateTime(member.modifiedAt)}{member.modifiedBy && <span className="block truncate text-200 font-normal text-muted-foreground">{member.modifiedBy}</span>}</> },
        ]} />
      ) : (
        <div className="border-b border-border px-4 py-3"><p className="text-400 font-semibold" aria-hidden>New {entity.name.toLowerCase()}</p></div>
      )}
      {member && (
        <StageStrip className="border-b border-border px-4 py-3" current={member.status} reachable={moves}
          done={[...new Set(load.history.map((h) => h.status))].filter((st) => st !== member.status)}
          stages={STAGES.map((st) => ({ id: st, label: STATUS_LABEL[st] }))} />
      )}

      <form ref={formRef} onSubmit={save} noValidate className="flex flex-col gap-4 border-b border-border p-4">
        {heldNavigation && dirty && (
          <Notice tone="warning" actions={<>
            <Button ref={heldSave} size="sm" variant="secondary" busy={busy} onClick={() => formRef.current?.requestSubmit()}>{primary}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setForm(base); onDiscard?.(); }}>Discard</Button>
          </>}>Save or discard your changes first</Notice>
        )}
        {(pending || requestId) ? (
          <Notice tone="info" actions={own?.canEdit && entity.canSubmit && (
            <InlineConfirm label="Withdraw" question="Withdraw this request?" confirmLabel="Withdraw request" busy={busy} onConfirm={withdraw} />
          )}>
            {saved && <p className="font-semibold">{saved}</p>}
            <p><span>{own && own.state !== 'pending' ? `Request ${own.state}` : 'Change pending'}</span>
              {requestId && <> · <a href={formatRoute({ view: 'request', id: requestId })} className={linkClass}>Open request</a></>}
              {own?.state === 'approved' && own.kind === 'create' && <> · <a href={formatRoute({ view: 'member', model: modelCode, entity: entityCode, code: own.code })}
                className={linkClass}>Open member</a></>}</p>
            {reqError && <p className="text-destructive">{reqError}</p>}
          </Notice>
        ) : readOnly && (
          <Notice tone="info">{member?.status === 'retired' ? 'Retired members are kept for history and cannot be changed.'
            : locked ? `${locked}. Only model administrators can change members until it is unlocked.` : 'You can view this member but not change it.'}</Notice>
        )}
        <div className="grid gap-x-4 gap-y-3 @[520px]:grid-cols-2">
          {!member && (
            <Field label="Code" required error={fieldError('code')}>
              {(p) => <input {...p} readOnly={!!own} className={controlClass} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />}
            </Field>
          )}
          <Field label="Name" error={fieldError('name')}>
            {(p) => <input {...p} readOnly={readOnly} className={controlClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
          </Field>
          {/* A new member has no hidden values to show: fields you cannot read stay off the form. */}
          {attrs.filter((a) => member || own || a.access !== 'none').map((a) => {
            const v = form.values[a.code];
            if (masked.includes(a.code)) {
              return (
                <Field key={a.code} label={a.name}>
                  {(p) => <div {...p} className={`${controlClass} flex items-center bg-muted`}><MaskedValue /></div>}
                </Field>
              );
            }
            const fixed = readOnly || a.access !== 'write';
            const capacity = a.dataType === 'text' && a.length ? { used: typeof v === 'string' ? v.length : 0, max: a.length } : undefined;
            return (
              <Field key={a.code} label={a.name} error={fieldError(a.code)} inline={a.dataType === 'bool'} required={a.mandatory} capacity={fixed ? undefined : capacity}>
                {(p) => <ValueInput {...p} attr={a} readOnly={fixed} options={options[a.code]} value={v ?? null} more={more[a.code]}
                  onSearch={(q) => {
                    const seq = ++searchSeq.current;
                    mdm('queryMembers', {
                      ...a.reference!, search: q, filters: [{ field: 'status', op: 'ne', value: 'retired' }], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 20,
                    }).then((r) => { if (seq === searchSeq.current) setOptions((o) => ({ ...o, [a.code]: r.rows.map((x) => ({ code: x.code, name: x.name })) })); }, () => {});
                  }}
                  onChange={(nv) => setForm((f) => ({ ...f, values: { ...f.values, [a.code]: nv } }))} />}
              </Field>
            );
          })}
        </div>
        {!inPreview && failure}
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" busy={busy} disabled={approval && !own && !dirty}>{primary}</Button>
            {(member || own) && dirty && <Button variant="ghost" onClick={() => setForm(base)}>Undo changes</Button>}
            <p role="status" className="text-200 text-muted-foreground">{!dirty && !pending && !requestId && saved}</p>
            {moves.length > 0 && (
              <div role="group" aria-label="Change status" className="ml-auto flex flex-wrap items-center gap-2">
                {moves.filter((st) => st !== 'retired').map((st) => (
                  <Button key={st} variant="secondary" disabled={busy || dirty} onClick={() => move(st)}>{MOVE_LABEL[st]}</Button>
                ))}
                {moves.includes('retired') && (
                  <div className="ml-4">
                    <InlineConfirm label={MOVE_LABEL.retired} question={approval ? `Ask to retire ${member!.code}? An approver decides.` : `Retire ${member!.code}? It stays in the history and can't be edited again.`} confirmLabel={MOVE_LABEL.retired}
                      busy={busy} disabled={dirty} onConfirm={() => move('retired')} />
                  </div>
                )}
              </div>
            )}
            {member && dirty && moves.length > 0 && <p className="w-full text-200 text-muted-foreground">Save or undo your changes before changing the status.</p>}
          </div>
        )}
        {/* After the action row: a notice that arrives late must not push the button under the pointer. */}
        {entity.duplicateRules.length > 0 && (
          <DuplicateNotice modelCode={modelCode} entityCode={entityCode} code={member?.code} name={form.name} values={form.values} rules={entity.duplicateRules} />
        )}
      </form>

      {!!member?.validationIssues.length && (
        <section aria-labelledby="issues-h" className="flex flex-col gap-1 border-b border-border p-4">
          <h3 id="issues-h" className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">Issues</h3>
          <ul className="flex flex-col gap-0.5 text-130">
            {member.validationIssues.map((i, k) => <li key={k}>{issueText(i, attrs)}</li>)}
          </ul>
        </section>
      )}

      {member && (
        <section aria-labelledby="revisions-h" className="flex flex-col gap-1 p-4">
          <h3 id="revisions-h" ref={revisionsHeading} tabIndex={-1} className="text-110 focus:outline-none font-semibold uppercase tracking-[0.06em] text-muted-foreground">Revisions</h3>
          {(() => {
            // The same fields are hidden on every version: say so once instead of on each row.
            const newest = load.history.reduce<HistoryEntry | null>((x, h) => (!x || h.version > x.version ? h : x), null);
            const hiddenNames = (newest?.masked ?? []).map((c) => attrs.find((a) => a.code === c)?.name ?? c);
            return hiddenNames.length > 0 && <p className="text-200 text-muted-foreground">Hidden from you: {hiddenNames.join(', ')} <MaskedValue /></p>;
          })()}
          <RevisionTable rows={[...load.history].sort((a, b) => b.version - a.version).map((h) => ({
            version: h.version, status: <StatusBadge status={h.status} />, changedAt: formatDateTime(h.changedAt),
            changedBy: h.changedBy, channel: h.channel, fields: fields.get(h.version) ?? [],
            note: h.restoredFrom ? `Rolled back to version ${h.restoredFrom}` : undefined,
            action: canRestore && h.version < member.version && restoring !== h.version && (
              <Button size="sm" variant="ghost" disabled={busy || dirty || restoring !== null} aria-label={`Restore this version (${h.version})`}
                ref={(el) => { if (el && focusBack.current === h.version) { focusBack.current = null; el.focus(); } }}
                onClick={() => { setRestoreRan(false); setRestoring(h.version); }}>Restore this version</Button>
            ),
            detail: canRestore && restoring === h.version && (
              <RestorePreview version={h.version} changes={restoreChanges(h)} busy={busy} disabled={dirty} failure={inPreview && failure}
                onConfirm={() => restore(h.version)} onCancel={() => { focusBack.current = h.version; setRestoring(null); if (restoreRan) clear(); }} />
            ),
          }))} />
        </section>
      )}
    </div>
  );
}

/** In-place confirmation of a restore, listing what it changes (the house InlineConfirm pattern: focus on Cancel, Escape cancels). */
type RestoreChange = { text: string; fixed: boolean };

function RestorePreview({ version, changes, busy, disabled, failure, onConfirm, onCancel }: {
  version: number; changes: RestoreChange[]; busy: boolean;
  /** Unsaved edits: a restore would overwrite them. */
  disabled: boolean; failure: ReactNode; onConfirm: () => void; onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  const question = `Restore version ${version}?`;
  const fixed = changes.some((c) => c.fixed);
  return (
    <div role="group" aria-label={question} className="flex flex-col gap-2" onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); }}>
      <p className="font-semibold">{question}</p>
      {changes.length ? (
        <ul className="flex flex-col gap-0.5">{changes.map((c) => <li key={c.text}>{c.text}{c.fixed && ' (you can\'t change this)'}</li>)}</ul>
      ) : <p className="text-muted-foreground">Nothing to change</p>}
      {fixed && <p className="text-muted-foreground">This version can&apos;t be restored because it would change a field you can&apos;t change.</p>}
      <div className="flex items-center gap-2">
        {changes.length > 0 && !fixed && <Button size="sm" busy={busy} disabled={disabled} onClick={onConfirm}>Restore</Button>}
        <Button ref={cancel} size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
      {failure}
    </div>
  );
}

const STAGES: MemberStatus[] = ['draft', 'active', 'inactive', 'blocked', 'retired'];
