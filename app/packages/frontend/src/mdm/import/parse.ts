import Papa from 'papaparse';
import { readSheet } from 'read-excel-file/universal-single-thread';

export type Cell = string | number | boolean | Date | null;
export type Sheet = { headers: string[]; rows: Cell[][]; lines: number[]; warning: string | null };

const isBlank = (c: Cell) => c === null || (typeof c === 'string' && c.trim() === '');

export async function parseFile(file: File): Promise<Sheet> {
  const name = file.name.toLowerCase();
  let all: Cell[][];
  if (name.endsWith('.csv')) {
    const bytes = await file.arrayBuffer();
    let raw: string;
    try {
      raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      raw = new TextDecoder('windows-1252').decode(bytes); // German Excel's default "CSV (Trennzeichen-getrennt)"
    }
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    // shortcut: Papa guesses the delimiter from , ; tab | only, upgrade if other delimiters show up
    const delimiter = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' }).meta.delimiter;
    all = Papa.parse<string[]>(text, { delimiter }).data;
  } else if (name.endsWith('.xlsx')) {
    all = (await readSheet(file)) as Cell[][];
  } else throw new Error('Use an .xlsx or .csv file');

  const [head = [], ...rest] = all;
  const headers = head.map((h) => (h === null ? '' : String(h)));
  // lines stay the spreadsheet's own (header = 1) even though blank rows are skipped
  const kept = rest.map((r, i) => ({ r, line: i + 2 })).filter((x) => !x.r.every(isBlank));
  const rows = kept.map((x) => x.r);
  const warning = [headers, ...rows].some((r) => r.some((c) => typeof c === 'string' && c.includes('�')))
    ? 'Save the file as CSV UTF-8 and try again' : null;
  return { headers, rows, lines: kept.map((x) => x.line), warning };
}
