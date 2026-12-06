import { useRef, useState } from 'react';
import type { AttributeDto, FieldError, MemberValue, Result } from '@rayfin-app/shared';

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
    fieldError: (f: string) => errors.find((e) => e.field === f)?.message,
    /** Errors not owned by one of `fields`. */
    otherErrors: (fields: string[]) => errors.filter((e) => !e.field || !fields.includes(e.field)),
  };
}

/** Values the caller may write: masked and read-only fields are left out, so the server keeps what it stores. */
export const writableValues = (values: Record<string, MemberValue>, attrs: AttributeDto[], masked: string[]) =>
  Object.fromEntries(Object.entries(values).filter(([k]) => !masked.includes(k) && attrs.find((a) => a.code === k)?.access === 'write'));
