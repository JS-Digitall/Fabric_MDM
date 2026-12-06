import { useEffect, useMemo, useState } from 'react';
import { AllCommunityModule, ModuleRegistry, themeQuartz, type ColDef, type SortChangedEvent } from 'ag-grid-community';
import { AgGridReact } from 'ag-grid-react';
import type { CatalogDto, Filter, MemberRow, MemberStatus, OrderBy } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { cn } from '@/lib/utils';
import { controlClass } from './form';
import { STATUS_LABEL } from './lifecycle';
import { formatRoute } from './route';
import { Button } from './ui';

ModuleRegistry.registerModules([AllCommunityModule]);

const PAGE = 100;
const LIVE: MemberStatus[] = ['draft', 'active', 'inactive', 'blocked'];
const theme = themeQuartz.withParams({
  backgroundColor: 'var(--color-card)', foregroundColor: 'var(--color-foreground)', borderColor: 'var(--color-border)',
  headerBackgroundColor: 'var(--color-muted)', accentColor: 'var(--color-primary)', rowHoverColor: 'var(--color-hover)',
  fontFamily: 'inherit', fontSize: 13, borderRadius: 3, wrapperBorderRadius: 4,
});

type Query = { search: string; status: string; orderBy: OrderBy[] };
type Page = { rows: MemberRow[]; nextCursor: string | null };

/** Members of one entity: server-side search, status filter, sort and keyset paging ("Load more"). */
export function MemberList({ catalog, modelCode, entityCode }: { catalog: CatalogDto; modelCode: string; entityCode: string }) {
  const entity = catalog.models.find((m) => m.code === modelCode)?.entities.find((e) => e.code === entityCode);
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState<Query>({ search: '', status: 'live', orderBy: [] });
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const request = (after?: string) => {
    const filters: Filter[] = q.status === 'all' ? [] : [{ field: 'status', op: 'in', value: q.status === 'live' ? LIVE : [q.status] }];
    return mdm('queryMembers', {
      modelCode, entityCode, filters, orderBy: q.orderBy, pageSize: PAGE, ...(q.search ? { search: q.search } : {}), ...(after ? { after } : {}),
    });
  };

  useEffect(() => {
    let live = true;
    request().then(
      (p) => { if (live) { setPage(p); setError(null); } },
      (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
    // request reads q, modelCode and entityCode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, modelCode, entityCode]);

  async function loadMore() {
    if (!page?.nextCursor) return;
    setBusy(true);
    try {
      const next = await request(page.nextCursor);
      setPage({ rows: [...page.rows, ...next.rows], nextCursor: next.nextCursor });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const memberHref = (code: string) => formatRoute({ view: 'member', model: modelCode, entity: entityCode, code });
  const columns = useMemo<ColDef<MemberRow>[]>(() => {
    const noClientSort = () => 0; // the server sorts; the grid only reports which header was clicked
    const attrs = [...(entity?.attributes ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
    return [
      { colId: 'code', headerName: 'Code', field: 'code', width: 140, pinned: 'left', comparator: noClientSort, cellClass: 'font-monospace',
        cellRenderer: (p: { value: string }) => <a href={memberHref(p.value)} className="text-brand-foreground underline-offset-2 hover:underline">{p.value}</a> },
      { colId: 'name', headerName: 'Name', field: 'name', width: 220, comparator: noClientSort },
      { colId: 'status', headerName: 'Status', field: 'status', width: 110, comparator: noClientSort, valueFormatter: (p) => STATUS_LABEL[p.value as MemberStatus] ?? p.value },
      ...attrs.map((a): ColDef<MemberRow> => ({
        colId: a.code, headerName: a.name, width: a.displayWidth ?? 160, comparator: noClientSort,
        valueGetter: (p) => p.data?.values[a.code] ?? null,
        valueFormatter: (p) => p.value === null ? '' : a.dataType === 'bool' ? (p.value ? 'Yes' : 'No') : a.dataType === 'date' ? String(p.value).slice(0, 10) : String(p.value),
        cellClass: a.dataType === 'int' || a.dataType === 'decimal' ? 'font-numeric text-right' : undefined,
        type: a.dataType === 'int' || a.dataType === 'decimal' ? 'rightAligned' : undefined,
      })),
    ];
    // memberHref depends only on modelCode/entityCode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity, modelCode, entityCode]);

  if (!entity) return <p className="text-muted-foreground">No entity “{entityCode}”, or you have no access to it.</p>;

  function onSortChanged(e: SortChangedEvent<MemberRow>) {
    const orderBy = e.api.getColumnState().filter((c) => c.sort)
      .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0))
      .map((c) => ({ field: c.colId, dir: c.sort as 'asc' | 'desc' }));
    setQ((s) => ({ ...s, orderBy }));
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-heading text-2xl">{entity.name}</h2>
        <a href={formatRoute({ view: 'model', model: modelCode })} className="text-sm text-muted-foreground underline-offset-2 hover:underline">Model design</a>
        {entity.canWrite && (
          <a href={formatRoute({ view: 'newMember', model: modelCode, entity: entityCode })}
            className="ml-auto inline-flex h-9 items-center rounded-[var(--radius)] bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90">
            New member
          </a>
        )}
      </header>
      <div className="flex flex-wrap items-end gap-3">
        <input type="search" aria-label="Search members by code or name" placeholder="Search code or name, then Enter"
          className={cn(controlClass, 'max-w-sm')} value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') setQ((s) => ({ ...s, search: draft.trim() })); }} />
        <select aria-label="Status filter" className={cn(controlClass, 'w-44')} value={q.status} onChange={(e) => setQ((s) => ({ ...s, status: e.target.value }))}>
          <option value="live">Not retired</option>
          <option value="all">All statuses</option>
          {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">Members could not load: {error}</p>}
      {page === null && !error && <p className="text-muted-foreground" aria-live="polite">Loading members…</p>}
      {page && (
        <>
          <div className="w-full">
            <AgGridReact<MemberRow>
              theme={theme}
              rowData={page.rows}
              columnDefs={columns}
              getRowId={(p) => p.data.id}
              domLayout="autoHeight"
              suppressColumnVirtualisation
              onSortChanged={onSortChanged}
              onRowDoubleClicked={(e) => { if (e.data) window.location.hash = memberHref(e.data.code); }}
              onCellKeyDown={(e) => {
                if ((e.event as KeyboardEvent | undefined)?.key === 'Enter' && e.data) window.location.hash = memberHref(e.data.code);
              }}
              overlayNoRowsTemplate={q.search ? 'No members match this search.' : 'No members yet.'}
            />
          </div>
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            <span className="font-numeric">{page.rows.length} shown</span>
            {page.nextCursor && <Button variant="secondary" disabled={busy} onClick={() => void loadMore()}>Load more</Button>}
          </div>
        </>
      )}
    </div>
  );
}
