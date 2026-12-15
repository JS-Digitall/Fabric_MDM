import Papa from 'papaparse';
import type { EntityDto, FieldError, ImportRow } from '@rayfin-app/shared';
import { HIDDEN } from './export';
import type { Cell, Sheet } from './parse';

export type { Cell, Sheet };
export type Target = { kind: 'ignore' } | { kind: 'code' } | { kind: 'name' } | { kind: 'version' } | { kind: 'attr'; code: string };

const fe = (field: string | null, code: FieldError['code'], message: string): FieldError => ({ field, code, message });
const norm = (s: string) => s.trim().toLowerCase();
const key = (t: Target) => (t.kind === 'attr' ? `attr:${t.code}` : t.kind);

export function autoMap(headers: string[], entity: EntityDto): Target[] {
  const writable = entity.attributes.filter((a) => a.access === 'write');
  const taken = new Set<string>();
  return headers.map((h): Target => {
    const n = norm(h);
    const hits: Target[] = [];
    if (n === 'code') hits.push({ kind: 'code' });
    if (n === 'name') hits.push({ kind: 'name' });
    if (n === 'version') hits.push({ kind: 'version' });
    // the system Status column is never a target, but an attribute named Status must not swallow it
    if (n === 'status') hits.push({ kind: 'ignore' });
    for (const a of writable) if (norm(a.code) === n || norm(a.name) === n) hits.push({ kind: 'attr', code: a.code });
    const uniq = [...new Map(hits.map((t) => [key(t), t])).values()];
    if (uniq.length !== 1 || taken.has(key(uniq[0]))) return { kind: 'ignore' };
    taken.add(key(uniq[0]));
    return uniq[0];
  });
}

export function mappingErrors(targets: Target[]): string[] {
  const errors: string[] = [];
  if (!targets.some((t) => t.kind === 'code')) errors.push('Map one column to Code');
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const t of targets) {
    if (t.kind === 'ignore') continue;
    const k = key(t);
    if (seen.has(k)) twice.add(t.kind === 'attr' ? t.code : t.kind[0].toUpperCase() + t.kind.slice(1));
    seen.add(k);
  }
  for (const t of twice) errors.push(`${t} is mapped twice`);
  return errors;
}

export const isoDate = (d: Date) => (d.getTime() % 86_400_000 === 0 ? d.toISOString().slice(0, 10) : d.toISOString());

export function toImportRows(sheet: Sheet, targets: Target[], entity: EntityDto) {
  const types = new Map(entity.attributes.map((a) => [a.code, a.dataType]));
  const parsed: { line: number; row: ImportRow; errors: FieldError[] }[] = [];
  sheet.rows.forEach((cells, i) => {
    const line = sheet.lines[i];
    const row: ImportRow = { code: '', values: {} };
    const errors: FieldError[] = [];
    targets.forEach((t, c) => {
      const raw = cells[c] ?? null;
      // drop the quote the export puts before formula-like text
      const cell = typeof raw === 'string' ? raw.trim().replace(/^'(?=[=+\-@])/, '') : raw;
      // a value the export could not show (masked) is left out, as an empty cell is, so the server keeps it
      if (t.kind === 'ignore' || cell === null || cell === '' || cell === HIDDEN) return;
      if (t.kind === 'version') {
        const v = typeof cell === 'number' ? cell : /^\d+$/.test(String(cell)) ? Number(cell) : NaN;
        if (Number.isInteger(v)) row.version = v;
        else errors.push(fe('version', 'invalid', 'Version must be a whole number'));
        return;
      }
      const text = cell instanceof Date ? isoDate(cell) : String(cell);
      if (t.kind === 'code') row.code = text;
      else if (t.kind === 'name') row.name = text;
      else {
        const dt = types.get(t.code);
        const asText = dt === 'text' || dt === 'reference';
        row.values[t.code] = (typeof cell === 'number' || typeof cell === 'boolean') && !asText ? cell : text;
      }
    });
    parsed.push({ line, row, errors });
  });

  const counts = new Map<string, number>();
  // the database compares codes case-insensitively
  const ci = (c: string) => c.toLowerCase();
  for (const p of parsed) if (p.row.code) counts.set(ci(p.row.code), (counts.get(ci(p.row.code)) ?? 0) + 1);
  const rows: { line: number; row: ImportRow }[] = [];
  const errors: { line: number; code: string; errors: FieldError[] }[] = [];
  for (const p of parsed) {
    if (!p.row.code) p.errors.push(fe('code', 'required', 'Code is empty'));
    else if ((counts.get(ci(p.row.code)) ?? 0) > 1) p.errors.push(fe('code', 'duplicate', 'Appears more than once in the file'));
    if (p.errors.length) errors.push({ line: p.line, code: p.row.code, errors: p.errors });
    else rows.push({ line: p.line, row: p.row });
  }
  return { rows, errors };
}

export function failedRowsCsv(sheet: Sheet, failures: Map<number, string>): string {
  const data = sheet.rows
    .map((r, i) => ({ r, msg: failures.get(sheet.lines[i]) }))
    .filter((x) => x.msg !== undefined)
    .map(({ r, msg }) => [...sheet.headers.map((_, c) => { const v = r[c] ?? ''; return v instanceof Date ? isoDate(v) : v; }), msg]);
  return '﻿' + Papa.unparse({ fields: [...sheet.headers, 'Error'], data });
}
