import Papa from 'papaparse';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import type { DataType, EntityDto, HierarchyRow, MemberQuery, MemberRow, MemberValue } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';

export type ExportColumn<R = MemberRow> = { header: string; type: DataType | 'version'; get: (r: R) => MemberValue };
/** What an export reads: its columns, its pages through the API, its file name and what it counts. */
export type ExportSource<R> = {
  columns: ExportColumn<R>[]; page: (after?: string) => Promise<{ rows: R[]; nextCursor: string | null }>;
  fileName: (ext: 'csv' | 'xlsx') => string; noun: string;
};

/** A value the caller may not read: written as a word, so it is not mistaken for empty. */
export const HIDDEN = '(hidden)';

export function exportColumns(entity: EntityDto): ExportColumn[] {
  const attrs = entity.attributes.filter((a) => a.access !== 'none').sort((a, b) => a.displayOrder - b.displayOrder);
  return [
    { header: 'Code', type: 'text', get: (m) => m.code }, { header: 'Name', type: 'text', get: (m) => m.name },
    { header: 'Status', type: 'text', get: (m) => m.status }, { header: 'Version', type: 'version', get: (m) => m.version },
    ...attrs.map((a) => ({ header: a.name, type: a.dataType, get: (m: MemberRow) => (m.masked.includes(a.code) ? HIDDEN : m.values[a.code] ?? null) })),
  ];
}

export const hierarchyColumns: ExportColumn<HierarchyRow>[] = [
  { header: 'Level', type: 'int', get: (r) => r.level }, { header: 'Entity', type: 'text', get: (r) => r.entityCode },
  { header: 'Code', type: 'text', get: (r) => r.code }, { header: 'Name', type: 'text', get: (r) => r.name },
  { header: 'Parent level', type: 'int', get: (r) => r.parentLevel }, { header: 'Parent code', type: 'text', get: (r) => r.parentCode },
];

const PAGE = 500;
const after = (a?: string) => (a ? { after: a } : {});

export const memberSource = (entity: EntityDto, query: Omit<MemberQuery, 'pageSize' | 'after'>): ExportSource<MemberRow> => ({
  columns: exportColumns(entity), noun: 'members', fileName: (ext) => exportFileName(query.modelCode, query.entityCode, ext),
  page: (a) => mdm('queryMembers', { ...query, pageSize: PAGE, ...after(a) }),
});

export const hierarchySource = (modelCode: string, hierarchyCode: string): ExportSource<HierarchyRow> => ({
  columns: hierarchyColumns, noun: 'nodes', fileName: (ext) => exportFileName(modelCode, hierarchyCode, ext),
  page: (a) => mdm('readHierarchy', { modelCode, hierarchyCode, pageSize: PAGE, ...after(a) }),
});

export async function fetchAll<R>(source: ExportSource<R>, onProgress: (n: number) => void, signal: AbortSignal): Promise<R[]> {
  const all: R[] = [];
  let next: string | undefined;
  do {
    const page = await source.page(next);
    all.push(...page.rows);
    onProgress(all.length);
    next = page.nextCursor ?? undefined;
  } while (next && !signal.aborted);
  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
  return all;
}

export function toCsv<R>(cols: ExportColumn<R>[], rows: R[]): Blob {
  const text = Papa.unparse({ fields: cols.map((c) => c.header), data: rows.map((m) => cols.map((c) => c.get(m))) },
    // stops Excel running cells as formulas; a plain negative number stays as it is
    { escapeFormulae: /^(?:[=+@\t\r]|-(?!\d+(\.\d+)?$))/ });
  return new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
}

export function toXlsx<R>(cols: ExportColumn<R>[], rows: R[]): Promise<Blob> {
  const cell = (t: ExportColumn['type'], v: MemberValue) => {
    if (v === null || v === '') return null;
    if (v === HIDDEN) return { value: v, type: String };
    // Excel numbers hold about 15 significant digits, so longer decimals go out as text
    if (t === 'decimal' && String(v).replace(/\D/g, '').length > 15) return { value: String(v), type: String };
    if (t === 'version' || t === 'int' || t === 'decimal') return { value: Number(v), type: Number };
    if (typeof v === 'boolean') return { value: v, type: Boolean };
    if (t === 'date') return { value: new Date(String(v)), type: Date, format: String(v).length > 10 ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd' };
    return { value: String(v), type: String };
  };
  const data = [cols.map((c) => ({ value: c.header, fontWeight: 'bold' as const })), ...rows.map((m) => cols.map((c) => cell(c.type, c.get(m))))];
  return writeXlsxFile(data as never).toBlob();
}

export const exportFileName = (model: string, entity: string, ext: 'csv' | 'xlsx', today = new Date()) =>
  `${model}_${entity}_${[today.getFullYear(), today.getMonth() + 1, today.getDate()].map((n) => String(n).padStart(2, '0')).join('-')}.${ext}`;
