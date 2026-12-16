import { useEffect, useRef, useState } from 'react';
import { Button, formatInt, Popover } from '@/ui';
import { fetchAll, toCsv, toXlsx, type ExportSource } from './export';

/** Exports every row of a source (the member list's current query, a whole hierarchy) as CSV or Excel. */
export function ExportButton<R>({ source, disabled }: { source: ExportSource<R>; disabled?: boolean }) {
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []); // leaving mid-export must not download

  const run = async (ext: 'csv' | 'xlsx') => {
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setCount(0);
    try {
      const rows = await fetchAll(source, setCount, ctl.signal);
      const blob = ext === 'csv' ? toCsv(source.columns, rows) : await toXlsx(source.columns, rows);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = source.fileName(ext);
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCount(null);
    }
  };

  return (
    <>
      {count === null ? (
        <Popover label="Export format" trigger={(p) => <Button size="sm" variant="secondary" disabled={disabled} {...p}>Export</Button>}>
          <div className="flex flex-col gap-1">
            <Button size="sm" variant="ghost" onClick={() => void run('csv')}>CSV</Button>
            <Button size="sm" variant="ghost" onClick={() => void run('xlsx')}>Excel</Button>
          </div>
        </Popover>
      ) : (
        <>
          <span role="status" className="tabular text-200 text-muted-foreground">Exporting {formatInt(count)} {source.noun}…</span>
          <Button size="sm" variant="ghost" onClick={() => abort.current?.abort()}>Cancel</Button>
        </>
      )}
      {error && <p role="alert" className="text-130 text-destructive">{error}</p>}
    </>
  );
}
