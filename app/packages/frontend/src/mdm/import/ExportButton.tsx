import { useEffect, useRef, useState } from 'react';
import type { EntityDto, MemberQuery } from '@rayfin-app/shared';
import { Button, formatInt, Popover } from '@/ui';
import { exportFileName, fetchAll, toCsv, toXlsx } from './export';

/** Exports every member that matches the list's current query as CSV or Excel. */
export function ExportButton({ entity, query, disabled }: { entity: EntityDto; query: Omit<MemberQuery, 'pageSize' | 'after'>; disabled?: boolean }) {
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
      const rows = await fetchAll(query, setCount, ctl.signal);
      const blob = ext === 'csv' ? toCsv(entity, rows) : await toXlsx(entity, rows);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = exportFileName(query.modelCode, query.entityCode, ext);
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
          <span role="status" className="tabular text-200 text-muted-foreground">Exporting {formatInt(count)} members…</span>
          <Button size="sm" variant="ghost" onClick={() => abort.current?.abort()}>Cancel</Button>
        </>
      )}
      {error && <p role="alert" className="text-130 text-destructive">{error}</p>}
    </>
  );
}
