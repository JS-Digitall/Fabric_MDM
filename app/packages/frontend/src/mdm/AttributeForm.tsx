import { useState, type FormEvent } from 'react';
import type { AttributeDto, CatalogDto, DataType } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, Field, FormErrors } from '@/ui';
import { useAction } from './form';

const TYPES: [DataType, string][] = [
  ['text', 'Text'], ['int', 'Whole number'], ['decimal', 'Decimal'], ['date', 'Date'], ['bool', 'Yes / no'], ['reference', 'Reference'],
];
const OWN = ['code', 'name', 'dataType', 'length', 'precision', 'scale', 'reference', 'defaultValue', 'isSensitive'];
const num = (s: string) => (s.trim() === '' ? null : Number(s));

export function AttributeForm({ catalog, modelCode, entityCode, onAdded }: {
  catalog: CatalogDto; modelCode: string; entityCode: string; onAdded: (a: AttributeDto) => void;
}) {
  const empty = { code: '', name: '', dataType: 'text' as DataType, length: '100', precision: '18', scale: '2', target: '', mandatory: false, isSensitive: false, defaultValue: '' };
  const [f, setF] = useState(empty);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  const { busy, run, fieldError, otherErrors } = useAction();
  const scope = catalog.models.find((m) => m.code === modelCode)?.entities.find((e) => e.code === entityCode)?.scopeAttrs ?? [];
  const isScope = scope.some((s) => s?.toLowerCase() === f.code.trim().toLowerCase()); // a scope dimension cannot be sensitive
  const targets = catalog.models.flatMap((m) => m.entities.map((e) => ({ label: `${m.name} › ${e.name}`, ref: { modelCode: m.code, entityCode: e.code } })));

  function submit(ev: FormEvent) {
    ev.preventDefault();
    const t = f.dataType === 'reference' && f.target !== '' ? targets[Number(f.target)]?.ref ?? null : null;
    void run(() => mdm('addAttribute', {
      modelCode, entityCode,
      attribute: {
        code: f.code.trim(), name: f.name.trim(), dataType: f.dataType,
        length: f.dataType === 'text' ? num(f.length) : null,
        precision: f.dataType === 'decimal' ? num(f.precision) : null,
        scale: f.dataType === 'decimal' ? num(f.scale) : null,
        mandatory: f.mandatory, isSensitive: f.isSensitive && !isScope, defaultValue: f.defaultValue === '' ? null : f.defaultValue,
        displayWidth: null, description: null, reference: t,
      },
    }), (a) => { setF(empty); onAdded(a); });
  }

  return (
    <form onSubmit={submit} noValidate aria-label={`New attribute for ${entityCode}`} className="grid gap-3 border-t border-border pt-3 sm:grid-cols-4">
      <p className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground sm:col-span-4">New attribute</p>
      <Field label="Code" error={fieldError('code')} hint="Letters, digits and _">
        {(p) => <input {...p} className={`${controlClass} font-monospace`} value={f.code} onChange={(e) => set('code', e.target.value)} />}
      </Field>
      <Field label="Name" error={fieldError('name')}>
        {(p) => <input {...p} className={controlClass} value={f.name} onChange={(e) => set('name', e.target.value)} />}
      </Field>
      <Field label="Type" error={fieldError('dataType')}>
        {(p) => (
          <select {...p} className={controlClass} value={f.dataType} onChange={(e) => set('dataType', e.target.value as DataType)}>
            {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        )}
      </Field>
      {f.dataType === 'text' && (
        <Field label="Length" error={fieldError('length')} hint="Empty means unlimited">
          {(p) => <input {...p} inputMode="numeric" className={controlClass} value={f.length} onChange={(e) => set('length', e.target.value)} />}
        </Field>
      )}
      {f.dataType === 'decimal' && (<>
        <Field label="Precision" error={fieldError('precision')}>
          {(p) => <input {...p} inputMode="numeric" className={controlClass} value={f.precision} onChange={(e) => set('precision', e.target.value)} />}
        </Field>
        <Field label="Scale" error={fieldError('scale')}>
          {(p) => <input {...p} inputMode="numeric" className={controlClass} value={f.scale} onChange={(e) => set('scale', e.target.value)} />}
        </Field>
      </>)}
      {f.dataType === 'reference' && (
        <Field label="Target entity" error={fieldError('reference')}>
          {(p) => (
            <select {...p} className={controlClass} value={f.target} onChange={(e) => set('target', e.target.value)}>
              <option value="">Choose…</option>
              {targets.map((t, i) => <option key={i} value={String(i)}>{t.label}</option>)}
            </select>
          )}
        </Field>
      )}
      <Field label="Default value" error={fieldError('defaultValue')} hint={f.mandatory ? 'Fills existing members' : undefined}>
        {(p) => <input {...p} className={controlClass} value={f.defaultValue} onChange={(e) => set('defaultValue', e.target.value)} />}
      </Field>
      <Field label="Required" inline className="justify-end pb-2">
        {(p) => <input {...p} type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={f.mandatory} onChange={(e) => set('mandatory', e.target.checked)} />}
      </Field>
      <Field label="Sensitive" inline error={fieldError('isSensitive')} hint={isScope ? 'A scope dimension cannot be sensitive.' : 'Hidden from everyone until granted in Security.'}>
        {(p) => <input {...p} type="checkbox" className="size-4 accent-[var(--color-primary)]" disabled={isScope} checked={f.isSensitive && !isScope} onChange={(e) => set('isSensitive', e.target.checked)} />}
      </Field>
      <div className="flex flex-col gap-2 sm:col-span-4">
        <FormErrors errors={otherErrors(OWN)} />
        <div><Button type="submit" variant="secondary" busy={busy}>Add attribute</Button></div>
      </div>
    </form>
  );
}
