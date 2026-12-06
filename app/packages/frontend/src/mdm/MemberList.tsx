import { useEffect, useMemo, useState } from 'react';
import { AllCommunityModule, ModuleRegistry, type ColDef, type RowClassRules, type SortChangedEvent } from 'ag-grid-community';
import { AgGridReact } from 'ag-grid-react';
import type { CatalogDto, Filter, MemberRow, MemberStatus, OrderBy } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { cn } from '@/lib/utils';
import { STATUS_LABEL } from './lifecycle';
import { formatRoute } from './route';
import { Button, controlClass, formatDate, formatDecimal, formatInt, gridTheme, LoadingState, MaskedValue, PageHeader, StatusBadge } from '@/ui';

ModuleRegistry.registerModules([AllCommunityModule]);

const PAGE = 100;
const LIVE: MemberStatus[] = ['draft', 'active', 'inactive', 'blocked'];

type Query = { search: string; status: string; orderBy: OrderBy[] };
type Page = { rows: MemberRow[]; nextCursor: string | null };

/** Members of one entity: server-side search, status filter, sort and keyset paging ("Load more"). */
export function MemberList({ catalog, modelCode, entityCode, selectedCode, updated, reloadToken = 0, onOpen }: {
  catalog: CatalogDto; modelCode: string; entityCode: string;
  /** Member shown in the detail pane; its row is marked. */
  selectedCode?: string;
  /** A member saved elsewhere: replaces its row (by id) when newer, without a refetch. */
  updated?: MemberRow;
  /** Changing this refetches the first page (after a create). */
  reloadToken?: number;
  onOpen?: (code: string) => void;
}) {
  const entity = catalog.models.find((m) => m.code === modelCode)?.entities.find((e) => e.code === entityCode);
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState<Query>({ search: '', status: 'live', orderBy: [] });
  const [page, setPage] = useState<Page | null>(null);
  // Which query the shown page answers; while it differs from the current one, a request is running.
  const queryKey = JSON.stringify([q, modelCode, entityCode, reloadToken]);
  const [pageKey, setPageKey] = useState(queryKey);
  const fetching = page !== null && pageKey !== queryKey;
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
      (p) => { if (live) { setPage(p); setPageKey(queryKey); setError(null); } },
      (e: unknown) => { if (live) { setPageKey(queryKey); setError(e instanceof Error ? e.message : String(e)); } },
    );
    return () => { live = false; };
    // request reads q, modelCode and entityCode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, modelCode, entityCode, reloadToken]);

  // A newly saved member replaces its row once (state adjusted during render, not in an effect).
  const [applied, setApplied] = useState(updated);
  if (updated !== applied) {
    setApplied(updated);
    if (updated) setPage((p) => p && { ...p, rows: p.rows.map((r) => (r.id === updated.id && updated.version > r.version ? updated : r)) });
  }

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
  const open = (code: string) => (onOpen ? onOpen(code) : (window.location.hash = memberHref(code)));
  const rowClassRules = useMemo<RowClassRules<MemberRow>>(() => ({
    'is-retired': (p) => p.data?.status === 'retired',
    'is-selected': (p) => !!selectedCode && p.data?.code === selectedCode,
  }), [selectedCode]);
  const columns = useMemo<ColDef<MemberRow>[]>(() => {
    const noClientSort = () => 0; // the server sorts; the grid only reports which header was clicked
    const attrs = [...(entity?.attributes ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
    return [
      { colId: 'code', headerName: 'Code', field: 'code', width: 140, pinned: 'left', comparator: noClientSort,
        cellRenderer: (p: { value: string }) => <a href={memberHref(p.value)} className="font-semibold text-brand-foreground underline-offset-2 hover:underline">{p.value}</a> },
      { colId: 'name', headerName: 'Name', field: 'name', width: 220, comparator: noClientSort },
      { colId: 'status', headerName: 'Status', field: 'status', width: 120, comparator: noClientSort,
        valueFormatter: (p) => STATUS_LABEL[p.value as MemberStatus] ?? p.value,
        cellRenderer: (p: { value: MemberStatus }) => <StatusBadge status={p.value} /> },
      ...attrs.map((a): ColDef<MemberRow> => ({
        colId: a.code, headerName: a.name, width: a.displayWidth ?? 160, comparator: noClientSort,
        sortable: a.filterable, // the server refuses to sort by a field the caller cannot read on every row
        cellRendererSelector: (p) => (p.data?.masked.includes(a.code) ? { component: MaskedValue } : undefined),
        valueGetter: (p) => p.data?.values[a.code] ?? null,
        valueFormatter: (p) => p.value === null ? '' : a.dataType === 'bool' ? (p.value ? 'Yes' : 'No') : a.dataType === 'date' ? formatDate(String(p.value))
          : a.dataType === 'decimal' ? formatDecimal(String(p.value)) : a.dataType === 'int' ? formatInt(Number(p.value)) : String(p.value),
        type: a.dataType === 'int' || a.dataType === 'decimal' ? 'rightAligned' : undefined,
      })),
    ];
    // memberHref depends only on modelCode/entityCode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity, modelCode, entityCode]);

  if (!entity) return <p className="p-6 text-muted-foreground">No entity “{entityCode}”, or you have no access to it.</p>;

  function onSortChanged(e: SortChangedEvent<MemberRow>) {
    const orderBy = e.api.getColumnState().filter((c) => c.sort)
      .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0))
      .map((c) => ({ field: c.colId, dir: c.sort as 'asc' | 'desc' }));
    setQ((s) => ({ ...s, orderBy }));
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 border-b border-border px-4 py-3">
        <PageHeader
          title={entity.name}
          actions={<>
            <a href={formatRoute({ view: 'model', model: modelCode })} className="inline-flex h-8 items-center rounded-[var(--radius)] px-3 text-130 font-semibold hover:bg-hover">Model design</a>
            {entity.canWrite && (
              <a href={formatRoute({ view: 'newMember', model: modelCode, entity: entityCode })}
                className="inline-flex h-8 items-center rounded-[var(--radius)] bg-primary px-3 text-130 font-semibold text-primary-foreground transition-colors duration-[120ms] hover:bg-primary/90">
                New member
              </a>
            )}
          </>}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" aria-label="Search members by code or name" placeholder="Search code or name, then Enter"
            className={cn(controlClass, 'max-w-72')} value={draft}
            onChange={(e) => { setDraft(e.target.value); if (e.target.value === '') setQ((s) => (s.search ? { ...s, search: '' } : s)); }}
            onKeyDown={(e) => { if (e.key === 'Enter') setQ((s) => ({ ...s, search: draft.trim() })); }} />
          <select aria-label="Status filter" className={cn(controlClass, 'w-40')} value={q.status} onChange={(e) => setQ((s) => ({ ...s, status: e.target.value }))}>
            <option value="live">Not retired</option>
            <option value="all">All statuses</option>
            {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>
      {error && <p role="alert" className="px-4 py-3 text-130 text-destructive">Members could not load: {error}</p>}
      {page === null && !error && <div className="px-4 py-3"><LoadingState label="Loading members…" /></div>}
      {page && (
        <>
        <div aria-busy={fetching || undefined} className="min-h-0 flex-1 transition-opacity duration-[120ms] aria-busy:opacity-60">
          <AgGridReact<MemberRow>
            theme={gridTheme}
            rowData={page.rows}
            columnDefs={columns}
            getRowId={(p) => p.data.id}
            rowClassRules={rowClassRules}
            containerStyle={{ height: '100%' }}
            suppressColumnVirtualisation
            tabToNextCell={() => false /* Tab leaves the grid; arrows move inside it */}
            onSortChanged={onSortChanged}
            onRowDoubleClicked={(e) => { if (e.data) open(e.data.code); }}
            onCellKeyDown={(e) => {
              if ((e.event as KeyboardEvent | undefined)?.key === 'Enter' && e.data) open(e.data.code);
            }}
            overlayNoRowsTemplate={q.search ? 'No members match this search.' : 'No members yet.'}
          />
        </div>
        <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-200 text-muted-foreground">
          <span role="status" className="tabular">{formatInt(page.rows.length)} shown</span>
          {page.nextCursor && <Button variant="secondary" size="sm" busy={busy} onClick={() => void loadMore()}>Load more</Button>}
        </div>
        </>
      )}
    </div>
  );
}
