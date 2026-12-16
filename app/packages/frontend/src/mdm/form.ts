import { useRef, useState } from 'react';
import type { AttributeDto, EntityDto, FieldError, MemberValue, ModelDto, ModelLock, Result, ValidationIssue } from '@rayfin-app/shared';
import { formatDate, formatDateTime, formatDecimal } from '@/ui';

/** Runs a Function that returns `Result`, tracking busy state and field errors. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const inFlight = useRef(false); // a busy button stays focusable, so Enter or a second click must not send again
  async function run<T>(call: () => Promise<Result<T>>, onOk: (v: T) => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setErrors([]);
    try {
      const r = await call();
      if (r.ok) onOk(r.value);
      else setErrors(r.errors);
    } catch (e) {
      setErrors([{ field: null, code: 'invalid', message: e instanceof Error ? e.message : String(e) }]);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    run,
    errors,
    /** Drop the errors of a finished run, e.g. when the place that showed them closes. */
    clear: () => setErrors([]),
    fieldError: (f: string) => errors.find((e) => e.field === f)?.message,
    /** Errors not owned by one of `fields`. */
    otherErrors: (fields: string[]) => errors.filter((e) => !e.field || !fields.includes(e.field)),
  };
}

/**
 * Values the caller may write: masked and read-only fields are left out, so the server keeps what it stores.
 * With `loaded` (an update), only fields that differ from it are sent.
 */
export const writableValues = (values: Record<string, MemberValue>, attrs: AttributeDto[], masked: string[], loaded?: Record<string, MemberValue>) =>
  Object.fromEntries(Object.entries(values).filter(([k, v]) => !masked.includes(k) && attrs.find((a) => a.code === k)?.access === 'write'
    && (!loaded || JSON.stringify(loaded[k] ?? null) !== JSON.stringify(v ?? null))));

/** A value as text for read-only display: em dash for empty, Yes/No, exact decimals, calendar dates. */
export function show(v: MemberValue | undefined, attr?: AttributeDto) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (attr?.dataType === 'decimal') return formatDecimal(String(v));
  if (attr?.dataType === 'date') return formatDate(String(v));
  return String(v);
}

/** `name`, `code` or an attribute code, as the user knows it. */
export const fieldLabel = (f: string, attrs: AttributeDto[]) => (f === 'name' ? 'Name' : f === 'code' ? 'Code' : attrs.find((a) => a.code === f)?.name ?? f);

/** A rule issue as text: its template with the params filled in, the field by name. A masked issue has no params and reads as given. */
export const issueText = (i: ValidationIssue, attrs: AttributeDto[]) => {
  const text = i.template.replace(/\{(\w+)\}/g, (m, k: string) => (k in i.params ? (k === 'field' ? fieldLabel(i.params[k], attrs) : i.params[k]) : m));
  return i.ruleName ? `${i.ruleName}: ${text}` : text;
};

/** Issues counted, the stored "{n} more issues" marker as the n it stands for. */
export const issueCount = (issues: ValidationIssue[]) => issues.reduce((n, i) => n + (i.ruleId === null && i.template === '{n} more issues' ? Number(i.params.n) : 1), 0);

/** Administrators only: a rule changed after the last finished validate all began, so stored outcomes may be out of date. */
export const rulesChanged = (e: EntityDto) => !!e.rulesChangedAt && (!e.rulesValidatedAt || e.rulesChangedAt > e.rulesValidatedAt);

/** "Locked by {by} since {at}", the banner's words for a model lock (E12). */
export const lockText = (l: ModelLock) => `Locked by ${l.by} since ${formatDateTime(l.at)}`;

/** Why the caller may not write members of `model` now: it is locked and they are not a model administrator. Null when nothing holds them off. The server still enforces it. */
export const lockReason = (model: ModelDto | undefined) => (model?.lock && !model.canAdmin ? lockText(model.lock) : null);
