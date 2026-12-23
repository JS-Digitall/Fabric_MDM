import { useEffect, useId, useState } from 'react';
import type { EntityDto, FieldAccess, FieldError, FieldRule, Result, Role } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { cn } from '@/lib/utils';
import { Button, controlClass, DataTable, Dialog, EmptyState, ErrorState, FormErrors, LoadingState } from '@/ui';
import { ROLE_LABEL } from '../lifecycle';

const ROLES = Object.keys(ROLE_LABEL) as Role[];
const CAN_WRITE: Role[] = ['administrator', 'steward', 'requestor']; // mirrors the server's write cap (requestors write via requests)
const ACCESS_LABEL: Record<FieldAccess, string> = { none: 'None', read: 'Read', write: 'Write' };

/** Roles × fields: defaults muted, overrides chosen per cell; the Sensitive flag per field. */
export function FieldAccessTab({ modelCode, entity, onChanged }: { modelCode: string; entity: EntityDto; onChanged: () => void }) {
  const [rules, setRules] = useState<FieldRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  // Per cell (`attribute|role`, or `sensitive|attribute`): its pending value and its last error.
  const [pending, setPending] = useState<Record<string, FieldAccess | ''>>({});
  const [errors, setErrors] = useState<Record<string, FieldError[]>>({});
  const [marking, setMarking] = useState<string | null>(null); // the attribute to confirm as sensitive
  const reasonId = useId();
  const reload = () => setReloads((n) => n + 1);
  const entityCode = entity.code;

  useEffect(() => {
    let live = true;
    mdm('getFieldAccess', { modelCode, entityCode }).then(
      (r) => { if (live) { setRules(r); setError(null); } },
      (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [modelCode, entityCode, reloads]);

  // Not useAction: each cell saves on its own, so a quick second change must not be dropped while the first is in flight.
  const without = <T,>(m: Record<string, T>, key: string) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== key));
  async function save(key: string, label: string, call: () => Promise<Result<unknown>>, after = reload) {
    const named = (es: FieldError[]) => es.map((e) => ({ ...e, field: null, message: `${label}: ${e.message}` }));
    setErrors((cur) => without(cur, key));
    let failed: FieldError[] = [];
    try {
      const r = await call();
      if (!r.ok) failed = named(r.errors);
    } catch (e) {
      failed = named([{ field: null, code: 'invalid', message: e instanceof Error ? e.message : String(e) }]);
    }
    if (failed.length) setErrors((cur) => ({ ...cur, [key]: failed }));
    setPending((cur) => without(cur, key));
    if (!failed.length) after();
  }
  const nameOf = (code: string) => entity.attributes.find((a) => a.code === code)?.name ?? code;
  const setAccess = (attributeCode: string, role: Role, access: FieldAccess | null) => {
    const key = `${attributeCode}|${role}`;
    setPending((cur) => ({ ...cur, [key]: access ?? '' }));
    void save(key, `${nameOf(attributeCode)}, ${ROLE_LABEL[role]}`, () => mdm('setFieldAccess', { modelCode, entityCode, attributeCode, role, access }));
  };
  const isSaving = (code: string) => pending[`sensitive|${code}`] !== undefined;
  const setSensitive = (code: string, isSensitive: boolean) => {
    const key = `sensitive|${code}`;
    setPending((cur) => ({ ...cur, [key]: '' }));
    void save(key, `Sensitive: ${nameOf(code)}`, () => mdm('updateAttribute', { modelCode, entityCode, code, isSensitive }), () => { reload(); onChanged(); });
  };

  if (error) return <ErrorState title="Field access could not load." message={error} onRetry={reload} />;
  if (!rules) return <LoadingState label="Loading field access…" />;
  const attrs = [...entity.attributes].sort((a, b) => a.displayOrder - b.displayOrder);
  if (attrs.length === 0) return <EmptyState title="This entity has only the built-in fields." />;
  const isScope = (code: string) => entity.scopeAttrs.some((s) => s?.toLowerCase() === code.toLowerCase());

  return (
    <div className="flex flex-col gap-3">
      {entity.scopeAttrs.some(Boolean) && <p id={reasonId} className="text-200 text-muted-foreground">Scope attributes cannot be sensitive.</p>}
      <FormErrors errors={Object.values(errors).flat()} />
      <div className="overflow-x-auto border-y border-border">
        <DataTable caption={`Field access of ${entity.name}`} columns={[
          { key: 'field', header: 'Field' }, { key: 'sensitive', header: 'Sensitive' }, ...ROLES.map((r) => ({ key: r, header: ROLE_LABEL[r] })),
        ]} rows={attrs.map((a) => ({
          field: (
            <span className="flex items-center gap-2">
              {a.name}
              {a.isSensitive && <span className="rounded-[var(--radius)] border border-border px-1.5 text-200 text-muted-foreground">Sensitive</span>}
            </span>
          ),
          sensitive: (
            <input type="checkbox" className="size-4 accent-[var(--color-primary)] aria-busy:cursor-wait aria-busy:opacity-70" aria-label={`Sensitive: ${a.name}`}
              checked={a.isSensitive} disabled={isScope(a.code)}
              aria-busy={isSaving(a.code) || undefined} aria-disabled={isSaving(a.code) || undefined} aria-describedby={isScope(a.code) ? reasonId : undefined}
              onChange={(e) => {
                if (isSaving(a.code)) return; // not `disabled`: that would drop keyboard focus
                if (!e.target.checked) return setSensitive(a.code, false);
                e.target.focus(); // Safari doesn't focus a clicked checkbox, and the dialog returns focus to where it was
                setMarking(a.code);
              }} />
          ),
          ...Object.fromEntries(ROLES.map((role) => {
            // Scope attributes take no overrides: readable by every role, writable by the write roles.
            if (isScope(a.code)) return [role, <span className="text-muted-foreground">{`Default (${CAN_WRITE.includes(role) ? 'Write' : 'Read'})`}</span>];
            const rule = rules.find((r) => r.attributeCode === a.code && r.role === role);
            if (!rule) return [role, <span className="text-muted-foreground">—</span>]; // not loaded yet (e.g. a field added since)
            const waiting = pending[`${a.code}|${role}`];
            return [role, (
              <select aria-label={`${a.name}, ${ROLE_LABEL[role]}`} aria-busy={waiting !== undefined || undefined}
                className={cn(controlClass, 'w-32', (waiting === undefined ? rule.isDefault : waiting === '') && 'text-muted-foreground', waiting !== undefined && 'opacity-70')}
                value={waiting ?? (rule.isDefault ? '' : rule.access)} onChange={(e) => setAccess(a.code, role, (e.target.value || null) as FieldAccess | null)}>
                <option value="">{rule.isDefault ? `Default (${ACCESS_LABEL[rule.access]})` : 'Default'}</option>
                {(['none', 'read', ...(CAN_WRITE.includes(role) ? ['write'] : [])] as FieldAccess[]).map((x) => <option key={x} value={x}>{ACCESS_LABEL[x]}</option>)}
              </select>
            )];
          })),
        }))} />
      </div>
      <Dialog open={marking !== null} onClose={() => setMarking(null)} title={`Mark ${nameOf(marking ?? '')} as sensitive?`} footer={<>
        <Button variant="secondary" onClick={() => setMarking(null)}>Cancel</Button>
        <Button variant="danger" onClick={() => { setMarking(null); setSensitive(marking!, true); }}>Mark as sensitive</Button>
      </>}>
        Its values are removed from every published release, including committed model versions. This can't be undone.
      </Dialog>
    </div>
  );
}
