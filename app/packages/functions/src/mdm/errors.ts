import type { FieldError } from '@rayfin-app/shared';

/**
 * A field error. `template` is English with {placeholders}, filled from `params` into `message`; a later
 * translated UI looks the template up and fills its own text, so the server needs no change for it.
 */
export function fe(
  field: string | null, code: FieldError['code'], template: string, params: Record<string, string | number | null | undefined> = {},
): FieldError {
  const message = template.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
  const kept = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v ?? null]));
  return { field, code, message, template, params: kept };
}
