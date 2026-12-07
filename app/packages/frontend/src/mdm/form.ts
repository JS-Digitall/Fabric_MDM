import { useRef, useState } from 'react';
import type { AttributeDto, FieldError, MemberValue, Result } from '@rayfin-app/shared';
import { formatDate, formatDecimal } from '@/ui';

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
