// SPIKE S3 (throwaway): AG Grid Community over the spikeQuery / spikeSaveBatch Functions.
import { AllCommunityModule, ModuleRegistry, type CellValueChangedEvent, type ColDef, type GridApi } from 'ag-grid-community';
import { AgGridReact } from 'ag-grid-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { getRayfinClient } from '../lib/rayfin-client';

ModuleRegistry.registerModules([AllCommunityModule]);

type Row = Record<string, unknown> & { code: string };
const EDITABLE = ['name', 'txt01', 'txt02', 'txt03', 'txt04', 'txt05', 'num01', 'num02', 'int1', 'bool1'];
const columns: ColDef<Row>[] = [
  { field: 'code', pinned: 'left' },
  { field: 'status' },
  { field: 'scope1' },
  ...EDITABLE.map((f) => ({ field: f, editable: true })),
];

async function fetchPage(after?: string): Promise<{ rows: Row[]; nextCursor: string | null }> {
  const c = await getRayfinClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (c as any).functions.spikeQuery.invoke({
    req: { filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 50, after },
  });
}

export function GridSpike() {
  const api = useRef<GridApi<Row> | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [next, setNext] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Map<string, Record<string, unknown>>>(new Map());
  const [status, setStatus] = useState('');

  const load = useCallback(async (after?: string) => {
    const page = await fetchPage(after);
    setRows(page.rows);
    setNext(page.nextCursor);
  }, []);

  useEffect(() => {
    let live = true;
    void fetchPage().then((page) => {
      if (live) { setRows(page.rows); setNext(page.nextCursor); }
    });
    return () => { live = false; };
  }, []);

  const onChange = (e: CellValueChangedEvent<Row>) => {
    const field = e.colDef.field!;
    setDirty((d) => new Map(d).set(e.data.code, { ...d.get(e.data.code), [field]: e.newValue }));
  };

  const save = useCallback(async () => {
    if (!dirty.size) return;
    const c = await getRayfinClient();
    const t0 = performance.now();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await (c as any).functions.spikeSaveBatch.invoke({
      rows: [...dirty].map(([code, values]) => ({ code, values })),
    });
    setStatus(`Saved ${res.saved} rows in ${(performance.now() - t0).toFixed(0)} ms`);
    setDirty(new Map());
  }, [dirty]);

  // Community has no range paste (Enterprise feature): paste a TSV block from the focused cell.
  const onPaste = (e: React.ClipboardEvent) => {
    const g = api.current;
    const focus = g?.getFocusedCell();
    if (!g || !focus || g.getEditingCells().length) return;
    e.preventDefault();
    const lines = e.clipboardData.getData('text/plain').replace(/\r/g, '').split('\n').filter(Boolean);
    const cols = g.getAllDisplayedColumns();
    const c0 = cols.indexOf(focus.column);
    lines.forEach((line, dr) => {
      const node = g.getDisplayedRowAtIndex(focus.rowIndex + dr);
      line.split('\t').forEach((v, dc) => {
        const col = cols[c0 + dc];
        if (node && col?.getColDef().editable) node.setDataValue(col, v);
      });
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); void save(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  return (
    <main style={{ padding: 16 }}>
      <h1>Grid spike</h1>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
        <button disabled={cursors.length < 2} onClick={() => { const c = cursors.slice(0, -1); setCursors(c); void load(c.at(-1)); }}>Previous</button>
        <button disabled={!next} onClick={() => { setCursors([...cursors, next!]); void load(next!); }}>Next</button>
        <button disabled={!dirty.size} onClick={() => void save()}>Save ({dirty.size})</button>
        <span role="status" aria-live="polite">{status}</span>
      </div>
      <div style={{ height: 600 }} onPaste={onPaste}>
        <AgGridReact<Row>
          rowData={rows}
          columnDefs={columns}
          getRowId={(p) => p.data.code}
          onGridReady={(e) => { api.current = e.api; }}
          onCellValueChanged={onChange}
          stopEditingWhenCellsLoseFocus
        />
      </div>
    </main>
  );
}
