import { useEffect, useState, type FormEvent } from 'react';
import type { AttributeDto, CatalogDto, HistoryEntry, MemberRow, MemberStatus, MemberValue } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, Field, FormErrors } from '@/ui';
import { useAction } from './form';
import { MOVE_LABEL, STATUS_LABEL, TRANSITIONS } from './lifecycle';
import { formatRoute } from './route';
import { ValueInput, type RefOption } from './valueInput';

type Form = { code: string; name: string; values: Record<string, MemberValue> };
type Load = { state: 'loading' } | { state: 'missing' } | { state: 'error'; message: string } | { state: 'ready'; member: MemberRow | null; history: HistoryEntry[] };

// An unticked Yes/No means No, so a new member starts at false rather than empty.
const defaultOf = (a: AttributeDto): MemberValue => a.dataType === 'bool' ? a.defaultValue === 'true' : a.defaultValue;
const CONFLICT = 'Someone else changed this member. Reload to see their version.';

/** Create (no `code`) or view/edit one member: values, lifecycle moves and history. */
export function MemberDetail({ catalog, modelCode, entityCode, code }: { catalog: CatalogDto; modelCode: string; entityCode: string; code?: string }) {
  const model = catalog.models.find((m) => m.code === modelCode);
  const entity = model?.entities.find((e) => e.code === entityCode);
  const attrs = [...(entity?.attributes ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
  const blank = (): Form => ({ code: '', name: '', values: Object.fromEntries(attrs.map((a) => [a.code, defaultOf(a)])) });

  const [load, setLoad] = useState<Load>(code === undefined ? { state: 'ready', member: null, history: [] } : { state: 'loading' });
  const [form, setForm] = useState<Form>(blank);
  const [reloads, setReloads] = useState(0);
  const [options, setOptions] = useState<Record<string, RefOption[]>>({});
  const { busy, run, fieldError, otherErrors } = useAction();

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

  if (!model || !entity) return <p className="text-muted-foreground">No entity “{entityCode}”, or you have no access to it.</p>;
  const listHref = formatRoute({ view: 'entity', model: modelCode, entity: entityCode });
  if (load.state === 'loading') return <p className="text-muted-foreground" aria-live="polite">Loading member…</p>;
  if (load.state === 'missing') return <p className="text-muted-foreground">No member “{code}” in {entity.name}, or it is outside your scope. <a className="text-brand-foreground underline" href={listHref}>Back to the list</a></p>;
  if (load.state === 'error') return <p role="alert" className="text-destructive">The member could not load: {load.message}</p>;

  const member = load.member;
  const readOnly = !entity.canWrite || member?.status === 'retired';
  const others = otherErrors(['code', 'name', ...attrs.map((a) => a.code)]);
  const conflict = others.some((e) => e.code === 'conflict');
  const fromMember = (m: MemberRow): Form => ({ code: m.code, name: m.name ?? '', values: { ...m.values } });
  const dirty = !!member && JSON.stringify(fromMember(member)) !== JSON.stringify({ ...form, values: { ...member.values, ...form.values } });

  function save(ev: FormEvent) {
    ev.preventDefault();
    const common = { modelCode, entityCode, name: form.name.trim() === '' ? null : form.name.trim(), values: form.values, channel: 'ui' as const };
    if (!member) {
      void run(() => mdm('createMember', { ...common, code: form.code.trim() }), (m) => {
        window.location.hash = formatRoute({ view: 'member', model: modelCode, entity: entityCode, code: m.code });
      });
    } else {
      void run(() => mdm('updateMember', { ...common, code: member.code, expectedVersion: member.version }), () => setReloads((n) => n + 1));
    }
  }
  function move(status: MemberStatus) {
    if (!member) return;
    void run(() => mdm('setMemberStatus', { modelCode, entityCode, code: member.code, expectedVersion: member.version, status, channel: 'ui' }),
      () => setReloads((n) => n + 1));
  }

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <header className="flex flex-col gap-1">
        <a href={listHref} className="text-sm text-brand-foreground underline-offset-2 hover:underline">← {entity.name}</a>
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="font-heading text-2xl">{member ? member.name ?? member.code : `New ${entity.name.toLowerCase()}`}</h2>
          {member && <span className="font-monospace text-sm text-muted-foreground">{member.code}</span>}
          {member && <StatusBadge status={member.status} />}
          {member && <span className="font-numeric text-xs text-muted-foreground">v{member.version}</span>}
        </div>
      </header>

      {member && !readOnly && TRANSITIONS[member.status].length > 0 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Change status">
          {TRANSITIONS[member.status].map((s) => (
            <Button key={s} variant={s === 'retired' || s === 'blocked' ? 'secondary' : 'primary'} disabled={busy || dirty} onClick={() => move(s)}>{MOVE_LABEL[s]}</Button>
          ))}
          {dirty && (<>
            <span className="text-sm text-muted-foreground">Save or undo your changes before changing the status.</span>
            <Button variant="ghost" onClick={() => setForm(fromMember(member))}>Undo changes</Button>
          </>)}
        </div>
      )}

      <form onSubmit={save} noValidate className="grid gap-4 rounded-[var(--radius-lg)] border border-border bg-card p-5 sm:grid-cols-2">
        {!member && (
          <Field label="Code" error={fieldError('code')}>
            {(p) => <input {...p} className={`${controlClass} font-monospace`} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />}
          </Field>
        )}
        <Field label="Name" error={fieldError('name')}>
          {(p) => <input {...p} disabled={readOnly} className={controlClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
        </Field>
        {attrs.map((a) => (
          <Field key={a.code} label={a.name} error={fieldError(a.code)} inline={a.dataType === 'bool'} hint={a.mandatory ? 'Required' : undefined}>
            {(p) => <ValueInput {...p} attr={a} disabled={readOnly} options={options[a.code]} value={form.values[a.code] ?? null}
              onChange={(v) => setForm((f) => ({ ...f, values: { ...f.values, [a.code]: v } }))} />}
          </Field>
        ))}
        <div className="flex flex-col gap-2 sm:col-span-2">
          {conflict ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
              <span>{CONFLICT}</span>
              <Button variant="secondary" onClick={() => setReloads((n) => n + 1)}>Reload</Button>
            </div>
          ) : <FormErrors errors={others} />}
          {!readOnly && <div><Button type="submit" disabled={busy}>{member ? 'Save' : 'Create member'}</Button></div>}
          {readOnly && <p className="text-sm text-muted-foreground">{member?.status === 'retired' ? 'Retired members are kept for history and cannot be changed.' : 'You can view this member but not change it.'}</p>}
        </div>
      </form>

      {member && (
        <section aria-labelledby="history-h" className="flex flex-col gap-2">
          <h3 id="history-h" className="font-heading text-lg">History</h3>
          <ol className="flex flex-col border-l border-border">
            {[...load.history].sort((a, b) => b.version - a.version).map((h) => (
              <li key={h.version} className="relative py-1.5 pl-4 text-sm">
                <span aria-hidden className="absolute -left-[3px] top-3 size-1.5 rounded-full bg-primary" />
                <span className="font-numeric">Version {h.version}</span>
                <span className="text-muted-foreground"> · {STATUS_LABEL[h.status]} · {h.changedBy} · {new Date(h.changedAt).toLocaleString()} · {h.channel}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

export function StatusBadge({ status }: { status: MemberStatus }) {
  const tone = status === 'active' ? 'bg-accent text-accent-foreground'
    : status === 'blocked' ? 'bg-destructive/10 text-destructive'
      : 'bg-muted text-muted-foreground';
  return <span className={`rounded-sm px-1.5 py-0.5 text-xs font-medium ${tone}`}>{STATUS_LABEL[status]}</span>;
}
