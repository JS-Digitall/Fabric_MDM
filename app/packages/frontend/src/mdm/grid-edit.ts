import type { AttributeDto, MemberRow, MemberValue } from '@rayfin-app/shared';
import { parts } from '@/ui/format';

/** Excel/TSV clipboard text → rows of cells. Rows end in \r\n, \n or a lone \r (old Mac Excel).
 *  Quoted cells may hold tabs, newlines and "" escapes. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/\r?\n$|\r$/, '');
  if (src === '') return [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A number as the grid shows it in `locale` (de "1.234,5") → dot-decimal text; other input is left for the server. */
function toNumber(t: string, locale?: string): string {
  const { group, decimal } = parts(locale);
  const g = /^\s$/.test(group) ? String.raw`\s` : esc(group); // fr/sv group with (narrow) no-break spaces; people type plain ones
  if (t.includes(decimal)) return t.replace(new RegExp(g, 'g'), '').replace(decimal, '.');
  // No decimal separator: only a strictly grouped integer (de "1.500", en "1,500") is thousands, so "10.5" stays 10.5.
  if (new RegExp(String.raw`^-?\d{1,3}(${g}\d{3})+$`).test(t)) return t.replace(new RegExp(g, 'g'), '');
  return t;
}

/** ISO, or `locale`'s short numeric date (de "1.2.20", en-US "2/1/2020") → ISO; other input is left for the server. */
function toDate(t: string, locale?: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const p = new Intl.DateTimeFormat(locale, { dateStyle: 'short' }).formatToParts(new Date(2020, 1, 1));
  const order = p.flatMap((x) => (x.type === 'day' || x.type === 'month' || x.type === 'year' ? [x.type] : []));
  const sep = p.find((x) => x.type === 'literal')?.value.trim();
  if (order.length !== 3 || !sep) return t;
  const n = String.raw`\s*${esc(sep)}\s*`;
  const m = new RegExp(String.raw`^(\d{1,4})${n}(\d{1,4})${n}(\d{1,4})$`).exec(t);
  if (!m) return t;
  const v = Object.fromEntries(order.map((k, i) => [k, m[i + 1]])) as Record<'day' | 'month' | 'year', string>;
  if (v.day.length > 2 || v.month.length > 2 || (v.year.length !== 2 && v.year.length !== 4)) return t;
  return `${v.year.length === 2 ? `20${v.year}` : v.year}-${v.month.padStart(2, '0')}-${v.day.padStart(2, '0')}`;
}

/** One pasted or typed string → the value sent to the server. Empty/whitespace → null. Numbers and dates are read
 *  in `locale` (default: the browser's, as the grid shows them), since Excel copies what it displays. */
export function toCellValue(attr: AttributeDto, raw: string, locale?: string): MemberValue {
  if (raw.trim() === '') return null;
  if (attr.dataType === 'text') return raw;
  const t = raw.trim();
  if (attr.dataType === 'bool') {
    if (/^(yes|true|wahr|1)$/i.test(t)) return true;
    if (/^(no|false|falsch|0)$/i.test(t)) return false;
  }
  if (attr.dataType === 'decimal' || attr.dataType === 'int') return toNumber(t, locale);
  if (attr.dataType === 'date') return toDate(t, locale);
  return t; // the server validates and reports `type`
}

/** Edits for one row: only fields whose value differs from `row`. Name uses key 'name'. */
export type RowEdits = { baseVersion: number; name?: string | null; values: Record<string, MemberValue> };

// int values come back as numbers but are edited as strings, so 7 and '7' are the same; null stays distinct
const same = (a: unknown, b: unknown) => (a == null || b == null ? a == b : String(a) === String(b));

export function withEdit(edits: RowEdits | undefined, row: MemberRow, field: string, value: MemberValue): RowEdits | undefined {
  const next: RowEdits = { baseVersion: edits?.baseVersion ?? row.version, values: { ...edits?.values } };
  if (edits && 'name' in edits) next.name = edits.name;
  if (field === 'name') {
    if (same(row.name, value)) delete next.name; else next.name = value as string | null;
  } else if (same(row.values[field], value)) delete next.values[field];
  else next.values[field] = value;
  return 'name' in next || Object.keys(next.values).length ? next : undefined;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
