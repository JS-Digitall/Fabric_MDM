import Papa from 'papaparse';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import type { DataType, EntityDto, MemberQuery, MemberRow, MemberValue } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';

export type ExportColumn = { header: string; type: DataType | 'version'; get: (m: MemberRow) => MemberValue };

export function exportColumns(entity: EntityDto): ExportColumn[] {
  const attrs = entity.attributes.filter((a) => a.access !== 'none').sort((a, b) => a.displayOrder - b.displayOrder);
  return [
    { header: 'Code', type: 'text', get: (m) => m.code }, { header: 'Name', type: 'text', get: (m) => m.name },
    { header: 'Status', type: 'text', get: (m) => m.status }, { header: 'Version', type: 'version', get: (m) => m.version },
    ...attrs.map((a) => ({ header: a.name, type: a.dataType, get: (m: MemberRow) => m.values[a.code] ?? null })),
  ];
}

const PAGE = 500;

export async function fetchAll(query: Omit<MemberQuery, 'pageSize' | 'after'>, onProgress: (n: number) => void, signal: AbortSignal): Promise<MemberRow[]> {
  const all: MemberRow[] = [];
  let after: string | undefined;
  do {
    const page = await mdm('queryMembers', { ...query, pageSize: PAGE, ...(after ? { after } : {}) });
    all.push(...page.rows);
    onProgress(all.length);
    after = page.nextCursor ?? undefined;
  } while (after && !signal.aborted);
  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
  return all;
}

export function toCsv(entity: EntityDto, rows: MemberRow[]): Blob {
  const cols = exportColumns(entity);
  const text = Papa.unparse({ fields: cols.map((c) => c.header), data: rows.map((m) => cols.map((c) => c.get(m))) },
    // stops Excel running cells as formulas; a plain negative number stays as it is
    { escapeFormulae: /^(?:[=+@\t\r]|-(?!\d+(\.\d+)?$))/ });
  return new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
}

export function toXlsx(entity: EntityDto, rows: MemberRow[]): Promise<Blob> {
  const cols = exportColumns(entity);
  const cell = (t: ExportColumn['type'], v: MemberValue) => {
    if (v === null || v === '') return null;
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
