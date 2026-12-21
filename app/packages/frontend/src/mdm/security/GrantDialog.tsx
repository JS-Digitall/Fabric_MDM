import { useEffect, useId, useState, type FormEvent } from 'react';
import type { AccessGrant, EntityDto, Role } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Button, controlClass, Dialog, Field, FormErrors, Notice } from '@/ui';
import { useAction } from '../form';
import { ROLE_LABEL } from '../lifecycle';

const ROLES = Object.keys(ROLE_LABEL) as Role[];
const PICK_LIMIT = 200; // longer dimension lists get a code field, checked on save
type Values = { code: string; name: string | null }[] | 'code';

/**
 * Grant (or edit) one role assignment on a model, an entity, or all models (`modelCode` null).
 * Only an entity target has scope controls: one per dimension the entity defines.
 */
export function GrantDialog({ modelCode, entity, grant, onClose, onSaved }: {
  modelCode: string | null; entity: EntityDto | null; grant?: AccessGrant; onClose: () => void; onSaved: (g: AccessGrant) => void;
}) {
  const [email, setEmail] = useState(grant?.userEmail ?? '');
  const [role, setRole] = useState<Role>(grant?.role ?? 'steward');
  const [scopes, setScopes] = useState(() => (grant?.scopes ?? [null, null, null]).map((s) => s ?? ''));
  const [values, setValues] = useState<(Values | undefined)[]>([]);
  const { busy, run, fieldError, otherErrors } = useAction();
  const dims = entity ? ([0, 1, 2] as const).filter((i) => entity.scopeAttrs[i] !== null) : [];

  const entityCode = entity?.code ?? null;
  useEffect(() => {
    if (!entityCode || !modelCode) return undefined;
    let live = true;
    for (const i of dims) {
      mdm('listScopeValues', { modelCode, entityCode, dimension: (i + 1) as 1 | 2 | 3 }).then(
        (v) => v.length > PICK_LIMIT ? 'code' as const : v,
        () => 'code' as const, // lookup failed: typing the code still works
      ).then((v) => { if (live) setValues((cur) => { const n = [...cur]; n[i] = v; return n; }); });
    }
    return () => { live = false; };
  }, [modelCode, entityCode]); // eslint-disable-line react-hooks/exhaustive-deps -- dims derive from entity

  function submit(ev: FormEvent) {
    ev.preventDefault();
    const input = {
      userEmail: email.trim().toLowerCase(), role, modelCode, entityCode,
      // Only entity grants have scope controls. A model-wide edit keeps what it holds; a global grant has none.
      scopes: (entity ? scopes.map((s) => s.trim() || null) : modelCode !== null ? grant?.scopes ?? [null, null, null] : [null, null, null]) as AccessGrant['scopes'],
    };
    void run(() => (grant ? mdm('updateAccess', { ...input, id: grant.id }) : mdm('grantAccess', input)), onSaved);
  }

  const attrName = (i: number) => entity?.attributes.find((a) => a.code.toLowerCase() === entity.scopeAttrs[i]?.toLowerCase())?.name ?? entity?.scopeAttrs[i] ?? '';
  const setScope = (i: number, v: string) => setScopes((cur) => cur.map((s, j) => (j === i ? v : s)));
  const formId = useId();
  return (
    <Dialog open onClose={onClose} title={grant ? 'Edit access' : 'Grant access'} footer={<>
      <Button variant="secondary" onClick={onClose}>Cancel</Button>
      <Button type="submit" form={formId} busy={busy}>{grant ? 'Save' : 'Grant access'}</Button>
    </>}>
      <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-3">
        <Field label="Email" required error={fieldError('userEmail')}>
          {(p) => <input {...p} type="email" autoComplete="off" className={controlClass} value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="Role" error={fieldError('role')}>
          {(p) => (
            <select {...p} className={controlClass} value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          )}
        </Field>
        {dims.map((i) => {
          const v = values[i];
          return (
            <Field key={i} label={attrName(i)} error={fieldError(`scope${i + 1}`)} hint={v === 'code' ? 'Type a code, or leave empty for all.' : undefined}>
              {(p) => v === 'code'
                ? <input {...p} className={controlClass} value={scopes[i]} onChange={(e) => setScope(i, e.target.value)} />
                : (
                  <select {...p} className={controlClass} value={scopes[i]} disabled={!v} onChange={(e) => setScope(i, e.target.value)}>
                    <option value="">All</option>
                    {scopes[i] && !v?.some((x) => x.code === scopes[i]) && <option value={scopes[i]}>{scopes[i]}</option>}
                    {v?.map((x) => <option key={x.code} value={x.code}>{x.name ? `${x.name} (${x.code})` : x.code}</option>)}
                  </select>
                )}
            </Field>
          );
        })}
        {!entity && modelCode !== null && grant?.scopes.some(Boolean) && (
          <p className="text-200 text-muted-foreground">Scopes on this grant are kept; they apply per entity.</p>
        )}
        {modelCode === null && grant?.scopes.some(Boolean) && (
          <Notice tone="warning"><p>Saving removes the scopes {grant.scopes.filter(Boolean).join(', ')}: this grant will cover all rows.</p></Notice>
        )}
        <FormErrors errors={otherErrors(['userEmail', 'role', ...dims.map((i) => `scope${i + 1}`)])} />
      </form>
    </Dialog>
  );
}
