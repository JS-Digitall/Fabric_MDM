import type { AttributeDto, MemberValue } from '@rayfin-app/shared';
import { controlClass, type ControlProps } from '@/ui';

export interface RefOption { code: string; name: string | null }

/**
 * One control per data type. Numbers stay strings while typed, so a 38-digit decimal is never
 * rounded through a JS number; the server parses and validates. Empty means null.
 * Read-only text stays focusable and copyable; selects and checkboxes have no read-only state, so they disable.
 */
export function ValueInput({ attr, value, onChange, options, readOnly, more, onSearch, ...p }: ControlProps & {
  attr: AttributeDto; value: MemberValue; onChange: (v: MemberValue) => void; options?: RefOption[]; readOnly?: boolean;
  /** A reference with more choices than one page: a text box that searches as you type (`onSearch`) instead of a list. */
  more?: boolean; onSearch?: (q: string) => void;
}) {
  const str = value === null || value === undefined ? '' : String(value);
  const text = (v: string) => onChange(v === '' ? null : v);
  switch (attr.dataType) {
    case 'bool':
      return <input {...p} type="checkbox" disabled={readOnly} className="size-4 accent-[var(--color-primary)]" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case 'date':
      return <input {...p} type="date" readOnly={readOnly} className={controlClass} value={str.slice(0, 10)} onChange={(e) => text(e.target.value)} />;
    case 'int':
    case 'decimal':
      return <input {...p} type="text" inputMode={attr.dataType === 'int' ? 'numeric' : 'decimal'} readOnly={readOnly} className={`${controlClass} tabular text-right`} value={str} onChange={(e) => text(e.target.value)} />;
    case 'reference': {
      if (more) {
        const listId = `${p.id ?? attr.code}-choices`;
        return (
          <>
            <input {...p} type="text" role="combobox" list={listId} readOnly={readOnly} className={controlClass} value={str} placeholder="Type a code to search"
              onChange={(e) => { text(e.target.value); if (e.target.value) onSearch?.(e.target.value); }} />
            <datalist id={listId}>
              {options?.map((o) => <option key={o.code} value={o.code}>{o.name ?? o.code}</option>)}
            </datalist>
          </>
        );
      }
      const known = options?.some((o) => o.code === str);
      return (
        <select {...p} disabled={readOnly} className={controlClass} value={str} onChange={(e) => text(e.target.value)}>
          <option value="">{attr.mandatory ? 'Choose…' : 'None'}</option>
          {str && !known && <option value={str}>{str}</option>}
          {options?.map((o) => <option key={o.code} value={o.code}>{o.name ? `${o.name} (${o.code})` : o.code}</option>)}
        </select>
      );
    }
    default:
      return <input {...p} type="text" readOnly={readOnly} className={controlClass} value={str} onChange={(e) => text(e.target.value)} />;
  }
}
