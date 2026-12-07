import type { AttributeDto, MemberRow, MemberValue } from '@rayfin-app/shared';

/** Excel/TSV clipboard text → rows of cells. Quoted cells may hold tabs, newlines and "" escapes. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/\r?\n$/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || (c === '\r' && src[i + 1] === '\n')) {
      if (c === '\r') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

/** One pasted or typed string → the value sent to the server. Empty/whitespace → null. */
export function toCellValue(attr: AttributeDto, raw: string): MemberValue {
  if (raw.trim() === '') return null;
  if (attr.dataType === 'text') return raw;
  const t = raw.trim();
  if (attr.dataType === 'bool') {
    if (/^(yes|true|1)$/i.test(t)) return true;
    if (/^(no|false|0)$/i.test(t)) return false;
  }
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
