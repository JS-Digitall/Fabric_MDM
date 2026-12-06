import { useState } from 'react';
import type { FieldError, Result } from '@rayfin-app/shared';

export const controlClass =
  'h-9 w-full rounded-[var(--radius)] border border-input bg-card px-2.5 text-sm text-foreground ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[invalid=true]:border-destructive ' +
  'disabled:cursor-not-allowed disabled:border-border disabled:bg-muted';

/** Runs a Function that returns `Result`, tracking busy state and field errors. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldError[]>([]);
  async function run<T>(call: () => Promise<Result<T>>, onOk: (v: T) => void) {
    setBusy(true);
    setErrors([]);
    try {
      const r = await call();
      if (r.ok) onOk(r.value);
      else setErrors(r.errors);
    } catch (e) {
      setErrors([{ field: null, code: 'invalid', message: e instanceof Error ? e.message : String(e) }]);
    } finally {
      setBusy(false);
    }
  }
  return {
    busy,
    run,
    fieldError: (f: string) => errors.find((e) => e.field === f)?.message,
    /** Errors not owned by one of `fields`. */
    otherErrors: (fields: string[]) => errors.filter((e) => !e.field || !fields.includes(e.field)),
  };
}
