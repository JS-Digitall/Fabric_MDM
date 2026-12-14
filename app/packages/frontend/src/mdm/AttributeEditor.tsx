import { useState, type FormEvent } from 'react';
import type { AttributeDto, EntityDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, Field, FormErrors, InlineConfirm } from '@/ui';
import { useAction } from './form';

const OWN = ['code', 'mandatory', 'length', 'precision', 'scale', 'defaultValue'];
const text = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
const formOf = (a?: AttributeDto) => ({
  mandatory: a?.mandatory ?? false, length: text(a?.length), precision: text(a?.precision), scale: text(a?.scale), defaultValue: a?.defaultValue ?? '',
});

/** Change, retire or restore an existing attribute. The server refuses what would break members; its errors show here. */
export function AttributeEditor({ modelCode, entity, onSaved }: { modelCode: string; entity: EntityDto; onSaved: () => void }) {
  const [code, setCode] = useState('');
  const current = entity.attributes.find((a) => a.code === code);
  const [f, setF] = useState(formOf());
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  const { busy, run, fieldError, otherErrors, clear } = useAction();
  const key = { modelCode, entityCode: entity.code };

  // Only what differs from the stored attribute is sent.
  const was = formOf(current);
  // A typo is sent as typed so the server refuses it; Number('2O') is NaN, which JSON sends as null (unlimited).
  const num = (s: string) => (s.trim() === '' ? null : Number.isFinite(Number(s)) ? Number(s) : (s as unknown as number));
  const changes = current ? {
    ...(f.mandatory !== was.mandatory && { mandatory: f.mandatory }),
    ...(current.dataType === 'text' && f.length !== was.length && { length: num(f.length) }),
    ...(current.dataType === 'decimal' && f.precision !== was.precision && { precision: num(f.precision) ?? undefined }),
    ...(current.dataType === 'decimal' && f.scale !== was.scale && { scale: num(f.scale) ?? undefined }),
    ...(f.defaultValue !== was.defaultValue && { defaultValue: f.defaultValue === '' ? null : f.defaultValue }),
  } : {};

  function choose(next: string) {
    setCode(next);
    setF(formOf(entity.attributes.find((a) => a.code === next)));
    clear();
  }
  function submit(ev: FormEvent) {
    ev.preventDefault();
    void run(() => mdm('updateAttribute', { ...key, code, ...changes }), onSaved);
  }
  const retire = (c: string, retired: boolean) => void run(() => mdm('updateAttribute', { ...key, code: c, retired }), () => { choose(''); onSaved(); });

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <form onSubmit={submit} noValidate aria-label={`Change an attribute of ${entity.name}`} className="grid gap-3 sm:grid-cols-4">
        <p className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground sm:col-span-4">Change attribute</p>
        <Field label="Attribute" error={fieldError('code')}>
          {(p) => (
            <select {...p} className={controlClass} value={code} onChange={(e) => choose(e.target.value)}>
              <option value="">Choose…</option>
              {entity.attributes.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
            </select>
          )}
        </Field>
        {current?.dataType === 'text' && (
          <Field label="Length" error={fieldError('length')} hint="Can only grow; empty means unlimited">
            {(p) => <input {...p} inputMode="numeric" className={controlClass} value={f.length} onChange={(e) => set('length', e.target.value)} />}
          </Field>
        )}
        {current?.dataType === 'decimal' && (<>
          <Field label="Precision" error={fieldError('precision')}>
            {(p) => <input {...p} inputMode="numeric" className={controlClass} value={f.precision} onChange={(e) => set('precision', e.target.value)} />}
          </Field>
          <Field label="Scale" error={fieldError('scale')} hint="Can only grow">
            {(p) => <input {...p} inputMode="numeric" className={controlClass} value={f.scale} onChange={(e) => set('scale', e.target.value)} />}
          </Field>
        </>)}
        {current && (<>
          <Field label="Default value" error={fieldError('defaultValue')} hint="For new members only">
            {(p) => <input {...p} className={controlClass} value={f.defaultValue} onChange={(e) => set('defaultValue', e.target.value)} />}
          </Field>
          <Field label="Mandatory" inline error={fieldError('mandatory')} className="justify-end pb-2">
            {(p) => <input {...p} type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={f.mandatory} onChange={(e) => set('mandatory', e.target.checked)} />}
          </Field>
        </>)}
        <div className="flex flex-col gap-2 sm:col-span-4">
          <FormErrors errors={otherErrors(OWN)} />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="secondary" busy={busy} disabled={!current || !Object.keys(changes).length}>Save attribute</Button>
            {current && (
              <InlineConfirm label="Retire" question="Hide this attribute? Its values are kept." confirmLabel="Retire attribute"
                busy={busy} onConfirm={() => retire(current.code, true)} />
            )}
          </div>
        </div>
      </form>
      {!!entity.retired?.length && (
        <div className="flex flex-col gap-1">
          <p className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">Retired attributes</p>
          <ul className="flex flex-col gap-1">
            {entity.retired.map((r) => (
              <li key={r.code} className="flex items-center gap-3 text-130">
                <span>{r.name}</span><span className="font-monospace text-200 text-muted-foreground">{r.code}</span>
                <Button variant="ghost" aria-label={`Restore ${r.name}`} disabled={busy} onClick={() => retire(r.code, false)}>Restore</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
