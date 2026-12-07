import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AttributeDto, CatalogDto, HistoryEntry, MemberRow, MemberStatus, MemberValue } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import {
  Button, changedFields, controlClass, EmptyState, ErrorState, Field, FormErrors, formatDateTime, InlineConfirm, LoadingState, MaskedValue,
  Notice, RevisionTable, StageStrip, StatusBadge, TitleBlock,
} from '@/ui';
import { useAction, writableValues } from './form';
import { MOVE_LABEL, STATUS_LABEL, TRANSITIONS } from './lifecycle';
import { formatRoute } from './route';
import { ValueInput, type RefOption } from './valueInput';

type Form = { code: string; name: string; values: Record<string, MemberValue> };
type Load = { state: 'loading' } | { state: 'missing' } | { state: 'error'; message: string } | { state: 'ready'; member: MemberRow | null; history: HistoryEntry[] };

// An unticked Yes/No means No, so a new member starts at false rather than empty.
const defaultOf = (a: AttributeDto): MemberValue => a.dataType === 'bool' ? a.defaultValue === 'true' : a.defaultValue;
const CONFLICT = 'Someone else changed this member. Reload to see their version.';

/** Create (no `code`) or view/edit one member: values, lifecycle moves and history. */
export function MemberDetail({ catalog, modelCode, entityCode, code, showBack = true, heldNavigation, onDirtyChange, onDiscard, onSaved, onCreated }: {
  catalog: CatalogDto; modelCode: string; entityCode: string; code?: string;
  /** Show the link back to the list (when the list is not beside the detail). */
  showBack?: boolean;
  /** Navigation was held because of unsaved edits: ask to save or discard. */
  heldNavigation?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /** Unsaved edits were thrown away (after a held navigation). */
  onDiscard?: () => void;
  /** An existing member was saved or moved; gets the new row. */
  onSaved?: (m: MemberRow) => void;
  /** A new member was created; called before navigating to it. */
  onCreated?: (m: MemberRow) => void;
}) {
  const model = catalog.models.find((m) => m.code === modelCode);
  const entity = model?.entities.find((e) => e.code === entityCode);
  const attrs = [...(entity?.attributes ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
  const blank = (): Form => ({ code: '', name: '', values: Object.fromEntries(attrs.map((a) => [a.code, defaultOf(a)])) });

  const [load, setLoad] = useState<Load>(code === undefined ? { state: 'ready', member: null, history: [] } : { state: 'loading' });
  const [form, setForm] = useState<Form>(blank);
  const [reloads, setReloads] = useState(0);
  const [options, setOptions] = useState<Record<string, RefOption[]>>({});
  const { busy, run, errors, fieldError, otherErrors } = useAction();
  const formRef = useRef<HTMLFormElement>(null);
  const heldSave = useRef<HTMLButtonElement>(null);
  const [saved, setSaved] = useState<string | null>(null);

  // Unsaved edits: an existing member differs from its stored values; a new one from its defaults.
  const fromMember = (m: MemberRow): Form => ({ code: m.code, name: m.name ?? '', values: { ...m.values } });
  const stored = load.state === 'ready' ? load.member : null;
  const dirty = load.state === 'ready' && (stored
    ? JSON.stringify(fromMember(stored)) !== JSON.stringify({ ...form, values: { ...stored.values, ...form.values } })
    : JSON.stringify(form) !== JSON.stringify(blank()));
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
    if (errors.some((e) => e.field)) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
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

  const refAttrs = attrs.filter((a) => a.dataType === 'reference' && a.reference);
  const refKey = refAttrs.map((a) => `${a.code}=${a.reference!.modelCode}.${a.reference!.entityCode}`).join(',');
  useEffect(() => {
    let live = true;
    for (const a of refAttrs) {
      mdm('queryMembers', {
        ...a.reference!, filters: [{ field: 'status', op: 'ne', value: 'retired' }], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 500,
      }).then((p) => { if (live) setOptions((o) => ({ ...o, [a.code]: p.rows.map((r) => ({ code: r.code, name: r.name })) })); }, () => {});
    }
    return () => { live = false; };
    // refKey captures refAttrs' identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refKey]);

  if (!model || !entity) return <p className="p-4 text-muted-foreground">No entity “{entityCode}”, or you have no access to it.</p>;
  const listHref = formatRoute({ view: 'entity', model: modelCode, entity: entityCode });
  const back = showBack && <a href={listHref} className="text-200 font-semibold text-brand-foreground underline-offset-2 hover:underline">← Back to list</a>;
  if (load.state === 'loading') return <div className="p-4"><LoadingState label="Loading member…" /></div>;
  if (load.state === 'missing') return <div className="flex flex-col gap-2 p-4">{back}<EmptyState title={`No member “${code}” in ${entity.name}`}>It may not exist, or it is outside your scope.</EmptyState></div>;
  if (load.state === 'error') return <div className="p-4"><ErrorState title="The member could not load." message={load.message} onRetry={() => setReloads((n) => n + 1)} /></div>;

  const member = load.member;
  const readOnly = !entity.canWrite || member?.status === 'retired';
  const others = otherErrors(['code', 'name', ...attrs.map((a) => a.code)]);
  const conflict = others.some((e) => e.code === 'conflict');
  const moves = member && !readOnly ? TRANSITIONS[member.status] : [];

  function save(ev: FormEvent) {
    ev.preventDefault();
    if (readOnly) return; // Enter in a lone text field submits even with no Save button
    const common = { modelCode, entityCode, name: form.name.trim() === '' ? null : form.name.trim(), values: writableValues(form.values, attrs, member?.masked ?? [], member?.values), channel: 'ui' as const };
    if (!member) {
      void run(() => mdm('createMember', { ...common, code: form.code.trim() }), (m) => {
        onCreated?.(m);
        window.location.hash = formatRoute({ view: 'member', model: modelCode, entity: entityCode, code: m.code });
      });
    } else {
      void run(() => mdm('updateMember', { ...common, code: member.code, expectedVersion: member.version }), (m) => applySaved(m, `Saved, version ${m.version}`));
    }
  }
  function move(status: MemberStatus) {
    if (!member) return;
    void run(() => mdm('setMemberStatus', { modelCode, entityCode, code: member.code, expectedVersion: member.version, status, channel: 'ui' }),
      (m) => applySaved(m, `Status is now ${STATUS_LABEL[m.status]}, version ${m.version}`));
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

  const fields = changedFields(load.history);
  return (
    <div className="@container flex flex-col">
      {back && <div className="px-4 pt-3">{back}</div>}
      <h2 className="sr-only">{member ? member.name ?? member.code : `New ${entity.name.toLowerCase()}`}</h2>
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
            <Button ref={heldSave} size="sm" variant="secondary" busy={busy} onClick={() => formRef.current?.requestSubmit()}>Save</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setForm(member ? fromMember(member) : blank()); onDiscard?.(); }}>Discard</Button>
          </>}>Save or discard your changes first</Notice>
        )}
        {readOnly && (
          <Notice tone="info">{member?.status === 'retired' ? 'Retired members are kept for history and cannot be changed.' : 'You can view this member but not change it.'}</Notice>
        )}
        <div className="grid gap-x-4 gap-y-3 @[520px]:grid-cols-2">
          {!member && (
            <Field label="Code" required error={fieldError('code')}>
              {(p) => <input {...p} className={controlClass} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />}
            </Field>
          )}
          <Field label="Name" error={fieldError('name')}>
            {(p) => <input {...p} readOnly={readOnly} className={controlClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
          </Field>
          {attrs.map((a) => {
            const v = form.values[a.code];
            if (member?.masked.includes(a.code)) {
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
                {(p) => <ValueInput {...p} attr={a} readOnly={fixed} options={options[a.code]} value={v ?? null}
                  onChange={(nv) => setForm((f) => ({ ...f, values: { ...f.values, [a.code]: nv } }))} />}
              </Field>
            );
          })}
        </div>
        {conflict ? (
          <Notice tone="danger" actions={<Button size="sm" variant="secondary" onClick={() => setReloads((n) => n + 1)}>Reload</Button>}>{CONFLICT}</Notice>
        ) : <FormErrors errors={others} />}
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" busy={busy}>{member ? 'Save' : 'Create member'}</Button>
            {member && dirty && <Button variant="ghost" onClick={() => setForm(fromMember(member))}>Undo changes</Button>}
            <p role="status" className="text-200 text-muted-foreground">{!dirty && saved}</p>
            {moves.length > 0 && (
              <div role="group" aria-label="Change status" className="ml-auto flex flex-wrap items-center gap-2">
                {moves.filter((st) => st !== 'retired').map((st) => (
                  <Button key={st} variant="secondary" disabled={busy || dirty} onClick={() => move(st)}>{MOVE_LABEL[st]}</Button>
                ))}
                {moves.includes('retired') && (
                  <div className="ml-4">
                    <InlineConfirm label={MOVE_LABEL.retired} question="Retire permanently?" confirmLabel={MOVE_LABEL.retired}
                      busy={busy} disabled={dirty} onConfirm={() => move('retired')} />
                  </div>
                )}
              </div>
            )}
            {member && dirty && moves.length > 0 && <p className="w-full text-200 text-muted-foreground">Save or undo your changes before changing the status.</p>}
          </div>
        )}
      </form>

      {member && (
        <section aria-labelledby="revisions-h" className="flex flex-col gap-1 p-4">
          <h3 id="revisions-h" className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">Revisions</h3>
          <RevisionTable rows={[...load.history].sort((a, b) => b.version - a.version).map((h) => ({
            version: h.version, status: <StatusBadge status={h.status} />, changedAt: formatDateTime(h.changedAt),
            changedBy: h.changedBy, channel: h.channel, fields: fields.get(h.version) ?? [], masked: h.masked,
          }))} />
        </section>
      )}
    </div>
  );
}

const STAGES: MemberStatus[] = ['draft', 'active', 'inactive', 'blocked', 'retired'];
