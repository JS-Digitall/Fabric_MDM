import { useEffect, useId, useState } from 'react';
import type { EntityDto, FieldAccess, FieldError, FieldRule, Result, Role } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { cn } from '@/lib/utils';
import { controlClass, DataTable, EmptyState, ErrorState, FormErrors, LoadingState } from '@/ui';
import { ROLE_LABEL } from '../lifecycle';

const ROLES = Object.keys(ROLE_LABEL) as Role[];
const CAN_WRITE: Role[] = ['administrator', 'steward', 'requestor']; // mirrors the server's write cap (requestors write via requests)
const ACCESS_LABEL: Record<FieldAccess, string> = { none: 'None', read: 'Read', write: 'Write' };

/** Roles × fields: defaults muted, overrides chosen per cell; the Sensitive flag per field. */
export function FieldAccessTab({ modelCode, entity, onChanged }: { modelCode: string; entity: EntityDto; onChanged: () => void }) {
  const [rules, setRules] = useState<FieldRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [errors, setErrors] = useState<FieldError[]>([]);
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
  async function save(call: () => Promise<Result<unknown>>, after = reload) {
    setErrors([]);
    try {
      const r = await call();
      if (r.ok) after(); else setErrors(r.errors);
    } catch (e) {
      setErrors([{ field: null, code: 'invalid', message: e instanceof Error ? e.message : String(e) }]);
    }
  }
  const setAccess = (attributeCode: string, role: Role, access: FieldAccess | null) =>
    void save(() => mdm('setFieldAccess', { modelCode, entityCode, attributeCode, role, access }));
  const setSensitive = (code: string, isSensitive: boolean) =>
    void save(() => mdm('updateAttribute', { modelCode, entityCode, code, isSensitive }), () => { reload(); onChanged(); });

  if (error) return <ErrorState title="Field access could not load." message={error} onRetry={reload} />;
  if (!rules) return <LoadingState label="Loading field access…" />;
  const attrs = [...entity.attributes].sort((a, b) => a.displayOrder - b.displayOrder);
  if (attrs.length === 0) return <EmptyState title="This entity has only the built-in fields." />;
  const isScope = (code: string) => entity.scopeAttrs.some((s) => s?.toLowerCase() === code.toLowerCase());

  return (
    <div className="flex flex-col gap-3">
      {entity.scopeAttrs.some(Boolean) && <p id={reasonId} className="text-200 text-muted-foreground">Scope attributes cannot be sensitive.</p>}
      <FormErrors errors={errors} />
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
            <input type="checkbox" className="size-4 accent-[var(--color-primary)]" aria-label={`Sensitive: ${a.name}`}
              checked={a.isSensitive} disabled={isScope(a.code)} aria-describedby={isScope(a.code) ? reasonId : undefined}
              onChange={(e) => setSensitive(a.code, e.target.checked)} />
          ),
          ...Object.fromEntries(ROLES.map((role) => {
            // Scope attributes take no overrides: readable by every role, writable by the write roles.
            if (isScope(a.code)) return [role, <span className="text-muted-foreground">{`Default (${CAN_WRITE.includes(role) ? 'Write' : 'Read'})`}</span>];
            const rule = rules.find((r) => r.attributeCode === a.code && r.role === role);
            if (!rule) return [role, <span className="text-muted-foreground">—</span>]; // not loaded yet (e.g. a field added since)
            return [role, (
              <select aria-label={`${a.name}, ${ROLE_LABEL[role]}`} className={cn(controlClass, 'w-32', rule.isDefault && 'text-muted-foreground')}
                value={rule.isDefault ? '' : rule.access} onChange={(e) => setAccess(a.code, role, (e.target.value || null) as FieldAccess | null)}>
                <option value="">{rule.isDefault ? `Default (${ACCESS_LABEL[rule.access]})` : 'Default'}</option>
                {(['none', 'read', ...(CAN_WRITE.includes(role) ? ['write'] : [])] as FieldAccess[]).map((x) => <option key={x} value={x}>{ACCESS_LABEL[x]}</option>)}
              </select>
            )];
          })),
        }))} />
      </div>
    </div>
  );
}
