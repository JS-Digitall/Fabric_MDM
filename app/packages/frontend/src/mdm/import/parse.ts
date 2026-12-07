import Papa from 'papaparse';
import { readSheet } from 'read-excel-file/universal-single-thread';

export type Cell = string | number | boolean | Date | null;
export type Sheet = { headers: string[]; rows: Cell[][]; warning: string | null };

const isBlank = (c: Cell) => c === null || (typeof c === 'string' && c.trim() === '');

export async function parseFile(file: File): Promise<Sheet> {
  const name = file.name.toLowerCase();
  let all: Cell[][];
  if (name.endsWith('.csv')) {
    const raw = await file.text();
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    // shortcut: Papa guesses the delimiter from , ; tab | only, upgrade if other delimiters show up
    all = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' }).data;
  } else if (name.endsWith('.xlsx')) {
    all = (await readSheet(file)) as Cell[][];
  } else throw new Error('Use an .xlsx or .csv file');

  const [head = [], ...rest] = all;
  const headers = head.map((h) => (h === null ? '' : String(h)));
  const rows = rest.filter((r) => !r.every(isBlank));
  const warning = [headers, ...rows].some((r) => r.some((c) => typeof c === 'string' && c.includes('�')))
    ? 'Save the file as CSV UTF-8 and try again' : null;
  return { headers, rows, warning };
}
