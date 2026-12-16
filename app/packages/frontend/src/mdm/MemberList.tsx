import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import {
  AllCommunityModule, ModuleRegistry, type CellClassParams, type ColDef, type EditableCallbackParams, type ICellRendererParams,
  type RowClassRules, type SortChangedEvent, type ValueSetterParams,
} from 'ag-grid-community';
import { AgGridReact } from 'ag-grid-react';
import { CircleAlert, Clock, TriangleAlert } from 'lucide-react';
import type {
  BatchRowInput, BatchRowResult, BatchSubmitResult, CatalogDto, FieldError, Filter, MemberRow, MemberStatus, MemberValue, OrderBy, Result,
} from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { cn } from '@/lib/utils';
import { ExportButton } from './import/ExportButton';
import { memberSource } from './import/export';
import { ImportWizard } from './import/ImportWizard';
import { ReleasesButton } from './ReleasePanel';
import { STATUS_LABEL } from './lifecycle';
import { formatRoute } from './route';
import { chunk, parseTsv, toCellValue, withEdit, type RowEdits } from './grid-edit';
import { issueCount, lockReason, rulesChanged } from './form';
import { Button, controlClass, formatDate, formatDecimal, formatInt, gridTheme, LoadingState, MaskedValue, Notice, PageHeader, StatusBadge } from '@/ui';

ModuleRegistry.registerModules([AllCommunityModule]);

const PAGE = 100;
const LIVE: MemberStatus[] = ['draft', 'active', 'inactive', 'blocked'];

type Query = { search: string; status: string; warnings: boolean; orderBy: OrderBy[] };
type Page = { rows: MemberRow[]; nextCursor: string | null; total?: number };
type Edits = Record<string, RowEdits>;
type Errors = Record<string, FieldError[]>;
type Change = [row: MemberRow, field: string, value: MemberValue];

const MAX_LOADED = 5000; // beyond this the browser slows down; the steward narrows the list instead
const BATCH = 500; // updateMembers and submitChangeRequests refuse more rows per call
// Row-level errors (field null, e.g. a version conflict) are shown on the code cell.
const errorCol = (e: FieldError) => e.field ?? 'code';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const omit = <T,>(o: Record<string, T>, keys: Iterable<string>) => { const n = { ...o }; for (const k of keys) delete n[k]; return n; };
const applyChanges = (cur: Edits, changes: Change[]) => {
  const next = { ...cur };
  for (const [row, field, value] of changes) {
    const e = withEdit(next[row.code], row, field, value);
    if (e) next[row.code] = e; else delete next[row.code];
  }
  return next;
};

/** Error state that is not colour-only: warning icon plus aria-invalid. */
function ErrorMark({ children }: { children: ReactNode }) {
  return (
    <span aria-invalid="true" className="inline-flex items-center gap-1">
      <CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />{children}
    </span>
  );
}
const ErrorCell = (p: ICellRendererParams<MemberRow>) => <ErrorMark>{p.valueFormatted ?? String(p.value ?? '')}</ErrorMark>;

/** Members of one entity: server-side search, status filter, sort and keyset paging ("Load more"),
 *  plus in-grid editing (cells, TSV paste) saved in batches with "Save all". */
export function MemberList({ catalog, modelCode, entityCode, selectedCode, updated, reloadToken = 0, onOpen, onChangedCount, discardToken = 0 }: {
  catalog: CatalogDto; modelCode: string; entityCode: string;
  /** Member shown in the detail pane; its row is marked. */
  selectedCode?: string;
  /** A member saved elsewhere: replaces its row (by id) when newer, without a refetch. */
  updated?: MemberRow;
  /** Changing this refetches the first page (after a create). */
  reloadToken?: number;
  onOpen?: (code: string) => void;
  /** Number of rows with unsaved edits (0 after save, discard or unmount). */
  onChangedCount?: (n: number) => void;
  /** Changing this drops all unsaved edits, row errors and save messages (a parent's "Discard"). */
  discardToken?: number;
}) {
  const model = catalog.models.find((m) => m.code === modelCode);
  const entity = model?.entities.find((e) => e.code === entityCode);
  const locked = lockReason(model); // edits made before the lock arrived can only be discarded
  // On an approval entity, edits are submitted as change requests.
  const approval = entity?.editMode === 'approval';
  const mayEdit = !!entity && (approval ? entity.canSubmit : entity.canWrite);
  const canEdit = mayEdit && !locked;
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState<Query>({ search: '', status: 'live', warnings: false, orderBy: [] });
  const [page, setPage] = useState<Page | null>(null);
  const [imports, setImports] = useState(0); // bumped after an import, to reload the page
  // Which query the shown page answers; while it differs from the current one, a request is running.
  const queryKey = JSON.stringify([q, modelCode, entityCode, reloadToken, imports]);
  const [pageKey, setPageKey] = useState(queryKey);
  const fetching = page !== null && pageKey !== queryKey;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const grid = useRef<AgGridReact<MemberRow>>(null);
  const [edits, setEdits] = useState<Edits>({});
  const [rowErrors, setRowErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState(0);
  const changed = Object.keys(edits).length;
  const dirty = changed > 0;
  // Grid callbacks read edit state from here, so columns are not rebuilt on every keystroke.
  const live = useRef({ edits, rowErrors, saving });
  useEffect(() => {
    live.current = { edits, rowErrors, saving };
    grid.current?.api?.refreshCells({ force: true });
  }, [edits, rowErrors, saving]);
  // Held in a ref so an inline parent callback does not re-fire on every render.
  const countCb = useRef(onChangedCount);
  useEffect(() => { countCb.current = onChangedCount; });
  useEffect(() => {
    countCb.current?.(changed);
    return () => countCb.current?.(0);
  }, [changed]);

  // Edits belong to one entity: drop them when the list switches entity (state adjusted during render).
  const entityKey = `${modelCode}/${entityCode}`;
  const [editsFor, setEditsFor] = useState(entityKey);
  const [discardedAt, setDiscardedAt] = useState(discardToken);
  if (editsFor !== entityKey || discardedAt !== discardToken) {
    setEditsFor(entityKey); setDiscardedAt(discardToken); setEdits({}); setRowErrors({}); setSaveError(null); setSkipped(0);
  }
  // A save answers for the edits it started from; once those are dropped, its results must not land on the new page.
  const editScope = useRef(entityKey + discardToken);
  useEffect(() => { editScope.current = entityKey + discardToken; }, [entityKey, discardToken]);
  // A row reverted to its original values has nothing left to save, so its errors go too.
  const orphanErrors = Object.keys(rowErrors).filter((c) => !(c in edits));
  if (orphanErrors.length) setRowErrors(omit(rowErrors, orphanErrors));

  const currentQuery = () => {
    const filters: Filter[] = q.status === 'all' ? [] : [{ field: 'status', op: 'in', value: q.status === 'live' ? LIVE : [q.status] }];
    if (q.warnings) filters.push({ field: 'validationStatus', op: 'eq', value: 'warnings' });
    return { modelCode, entityCode, filters, orderBy: q.orderBy, ...(q.search ? { search: q.search } : {}) };
  };
  const request = (after?: string) => mdm('queryMembers', { ...currentQuery(), pageSize: PAGE, ...(after ? { after } : {}) });

  useEffect(() => {
    let live = true;
    request().then(
      (p) => { if (live) { setPage(p); setPageKey(queryKey); setError(null); } },
      (e: unknown) => { if (live) { setPageKey(queryKey); setError(e instanceof Error ? e.message : String(e)); } },
    );
    return () => { live = false; };
    // request reads q, modelCode and entityCode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, modelCode, entityCode, reloadToken, imports]);

  // A newly saved member replaces its row once (state adjusted during render, not in an effect).
  const [applied, setApplied] = useState(updated);
  if (updated !== applied) {
    setApplied(updated);
    // Same version too: a change submitted for approval only marks the row pending.
    if (updated) setPage((p) => p && { ...p, rows: p.rows.map((r) => (r.id === updated.id && updated.version >= r.version ? updated : r)) });
    if (updated?.pending) setEdits((cur) => omit(cur, [updated.code])); // the row is locked now: its grid edits could not be submitted
  }

  async function loadMore() {
    if (!page?.nextCursor) return;
    setBusy(true);
    try {
      const next = await request(page.nextCursor);
      setPage((p) => p && { ...p, rows: [...p.rows, ...next.rows], nextCursor: next.nextCursor }); // a save may have replaced rows meanwhile
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveAll() {
    setSaving(true); setSaveError(null); setSkipped(0);
    const scope = editScope.current;
    const rows = Object.entries(edits).map(([code, e]): BatchRowInput => ({
      // the edit's base version, not the row's: a save elsewhere in between must surface as a conflict
      code, expectedVersion: e.baseVersion,
      ...('name' in e ? { name: e.name } : {}), ...(Object.keys(e.values).length ? { values: e.values } : {}),
    }));
    try {
      for (const part of chunk(rows, BATCH)) {
        const input = { modelCode, entityCode, channel: 'grid' as const, rows: part };
        const res: Result<(BatchRowResult | BatchSubmitResult)[]> = approval ? await mdm('submitChangeRequests', input) : await mdm('updateMembers', input);
        if (editScope.current !== scope) return;
        if (!res.ok) { setSaveError(`Changes could not be saved: ${res.errors.map((x) => x.message).join(' ')}`); return; }
        // A saved row is replaced by the stored member; a submitted one stays as it is, marked pending.
        const saved = new Map(res.value.flatMap((r) => (r.ok ? [[r.code, (m: MemberRow) => ('member' in r ? r.member : { ...m, pending: { requestId: r.request.id, mine: true } })] as const] : [])));
        setPage((p) => p && { ...p, rows: p.rows.map((r) => saved.get(r.code)?.(r) ?? r) });
        setEdits((cur) => omit(cur, saved.keys()));
        setRowErrors((cur) => ({ ...omit(cur, saved.keys()), ...Object.fromEntries(res.value.flatMap((r) => (r.ok ? [] : [[r.code, r.errors]]))) }));
      }
    } catch (e) {
      if (editScope.current === scope) setSaveError(`Changes could not be saved: ${message(e)}`);
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    setEdits({}); setRowErrors({}); setSaveError(null); setSkipped(0);
  }

  async function reloadRow(code: string) {
    try {
      const m = await mdm('getMember', { modelCode, entityCode, code });
      if (m) setPage((p) => p && { ...p, rows: p.rows.map((r) => (r.code === code ? m : r)) });
      setEdits((cur) => omit(cur, [code]));
      setRowErrors((cur) => omit(cur, [code]));
    } catch (e) {
      setSaveError(`Row could not be reloaded: ${message(e)}`);
    }
  }

  function goToCell(code: string, col: string) {
    const api = grid.current?.api;
    const row = page?.rows.find((r) => r.code === code);
    const node = row && api?.getRowNode(row.id);
    if (!api || node?.rowIndex == null) return;
    api.ensureNodeVisible(node);
    api.ensureColumnVisible(col);
    api.setFocusedCell(node.rowIndex, col);
  }

  // Paste a TSV block from the focused cell right and down over displayed columns; read-only cells keep their position.
  function onPaste(e: ClipboardEvent) {
    const api = grid.current?.api;
    const focus = api?.getFocusedCell();
    if (!api || !focus || live.current.saving || api.getEditingCells().length) return;
    const lines = parseTsv(e.clipboardData.getData('text/plain'));
    if (!lines.length) return;
    e.preventDefault();
    const cols = api.getAllDisplayedColumns();
    const start = cols.indexOf(focus.column);
    const changes: Change[] = [];
    let notLoaded = 0;
    lines.forEach((cells, i) => {
      const node = api.getDisplayedRowAtIndex(focus.rowIndex + i);
      if (!node?.data) { notLoaded++; return; }
      cells.forEach((raw, j) => {
        const col = cols[start + j];
        if (col?.isCellEditable(node)) changes.push([node.data!, col.getColId(), parseCell(col.getColId(), raw)]);
      });
    });
    setEdits((cur) => applyChanges(cur, changes));
    setSkipped(notLoaded);
  }

  const parseCell = (col: string, raw: string): MemberValue => {
    const attr = entity?.attributes.find((a) => a.code === col);
    return attr ? toCellValue(attr, raw) : raw.trim() === '' ? null : raw;
  };

  const memberHref = (code: string) => formatRoute({ view: 'member', model: modelCode, entity: entityCode, code });
  const open = (code: string) => (onOpen ? onOpen(code) : (window.location.hash = memberHref(code)));
  const rowClassRules = useMemo<RowClassRules<MemberRow>>(() => ({
    'is-retired': (p) => p.data?.status === 'retired',
    'is-selected': (p) => !!selectedCode && p.data?.code === selectedCode,
  }), [selectedCode]);
  const columns = useMemo<ColDef<MemberRow>[]>(() => {
    const noClientSort = () => 0; // the server sorts; the grid only reports which header was clicked
    const attrs = [...(entity?.attributes ?? [])].sort((a, b) => a.displayOrder - b.displayOrder);
    const editable = (col: string) => (p: EditableCallbackParams<MemberRow>) =>
      canEdit && !live.current.saving && !!p.data && p.data.status !== 'retired' && !p.data.pending && !p.data.masked.includes(col);
    const rowEdits = (row?: MemberRow) => (row ? live.current.edits[row.code] : undefined);
    const hasError = (row: MemberRow | undefined, col: string) => !!row && !!live.current.rowErrors[row.code]?.some((x) => errorCol(x) === col);
    const cellClassRules = (col: string) => ({
      'is-changed': (p: CellClassParams<MemberRow>) => {
        const e = p.data && live.current.edits[p.data.code];
        return !!e && (col === 'name' ? 'name' in e : col in e.values);
      },
      'is-error': (p: CellClassParams<MemberRow>) => !!p.data && !!live.current.rowErrors[p.data.code]?.some((x) => errorCol(x) === col),
    });
    // Never mutates rowData: the edit goes to `edits` and the cell refreshes from there.
    const valueSetter = (col: string) => (p: ValueSetterParams<MemberRow>) => {
      if (p.data) setEdits((cur) => applyChanges(cur, [[p.data!, col, parseCell(col, String(p.newValue ?? ''))]]));
      return false;
    };
    return [
      { colId: 'code', headerName: 'Code', field: 'code', initialWidth: 140, pinned: 'left', comparator: noClientSort, sortable: !dirty, cellClassRules: cellClassRules('code'),
        cellRenderer: (p: ICellRendererParams<MemberRow, string>) => {
          const link = <a href={memberHref(p.value!)} className="font-semibold text-brand-foreground underline-offset-2 hover:underline">{p.value}</a>;
          const cellBody = hasError(p.data, 'code') ? <ErrorMark>{link}</ErrorMark> : link;
          return p.data?.pending ? (
            <span className="inline-flex items-center gap-2">{cellBody}
              <span className="inline-flex items-center gap-1 text-200 text-muted-foreground"><Clock aria-hidden className="size-3.5 shrink-0" />pending</span>
            </span>
          ) : cellBody;
        } },
      { colId: 'name', headerName: 'Name', initialWidth: 220, comparator: noClientSort, sortable: !dirty,
        editable: editable('name'), valueSetter: valueSetter('name'), cellClassRules: cellClassRules('name'),
        valueGetter: (p) => { const e = rowEdits(p.data); return e && 'name' in e ? e.name : p.data?.name; },
        cellRendererSelector: (p) => (hasError(p.data, 'name') ? { component: ErrorCell } : undefined) },
      { colId: 'status', headerName: 'Status', field: 'status', initialWidth: 120, comparator: noClientSort, sortable: !dirty,
        valueFormatter: (p) => STATUS_LABEL[p.value as MemberStatus] ?? p.value,
        cellRenderer: (p: { value: MemberStatus }) => <span className="flex h-full items-center"><StatusBadge status={p.value} /></span> },
      ...attrs.map((a): ColDef<MemberRow> => ({
        colId: a.code, headerName: a.name, initialWidth: a.displayWidth ?? 160, comparator: noClientSort,
        sortable: !dirty && a.filterable, // the server refuses to sort by a field the caller cannot read on every row
        editable: a.access === 'write' && editable(a.code), valueSetter: valueSetter(a.code), cellClassRules: cellClassRules(a.code),
        cellRendererSelector: (p) => (p.data?.masked.includes(a.code) ? { component: MaskedValue } : hasError(p.data, a.code) ? { component: ErrorCell } : undefined),
        valueGetter: (p) => { const e = rowEdits(p.data); return e && a.code in e.values ? e.values[a.code] : p.data?.values[a.code] ?? null; },
        valueFormatter: (p) => p.value === null ? '' : a.dataType === 'bool' ? (p.value ? 'Yes' : 'No') : a.dataType === 'date' ? formatDate(String(p.value))
          : a.dataType === 'decimal' ? formatDecimal(String(p.value)) : a.dataType === 'int' && Number.isFinite(Number(p.value)) ? formatInt(Number(p.value)) : String(p.value), // a typed edit may not be a number yet
        type: a.dataType === 'int' || a.dataType === 'decimal' ? 'rightAligned' : undefined,
        // Numbers are edited as shown (de "12,5"): toCellValue reads that locale, so a raw "12.500" must not reach the editor.
        cellEditorParams: a.dataType === 'int' || a.dataType === 'decimal' ? { useFormatter: true } : undefined,
      })),
      // Last, so a pasted block runs from status straight into the attributes.
      { colId: 'validationStatus', headerName: 'Rules', field: 'validationStatus', initialWidth: 120, sortable: false,
        cellRenderer: (p: ICellRendererParams<MemberRow>) => {
          if (p.data?.validationStatus !== 'warnings') return <span className="text-muted-foreground">{p.data?.validationStatus === 'valid' ? 'Valid' : 'Not validated'}</span>;
          const n = issueCount(p.data.validationIssues);
          return <span className="inline-flex items-center gap-1 font-semibold text-status-draft"><TriangleAlert aria-hidden className="size-3.5 shrink-0" />{formatInt(n)} {n === 1 ? 'issue' : 'issues'}</span>;
        } },
    ];
    // memberHref and parseCell depend only on modelCode/entityCode/entity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity, modelCode, entityCode, dirty, canEdit]);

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
            {canEdit && (
              <a href={formatRoute({ view: 'newMember', model: modelCode, entity: entityCode })}
                className="inline-flex h-8 items-center rounded-[var(--radius)] bg-primary px-3 text-130 font-semibold text-primary-foreground transition-colors duration-[120ms] hover:bg-primary/90">
                New member
              </a>
            )}
          </>}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" aria-label="Search members by code or name" disabled={dirty}
            placeholder={dirty ? 'Save or discard changes first' : 'Search code or name, then Enter'}
            title="Finds codes and names that start with what you type. Start with * to find it anywhere, e.g. *gmbh."
            className={cn(controlClass, 'max-w-72')} value={draft}
            onChange={(e) => { setDraft(e.target.value); if (e.target.value === '') setQ((s) => (s.search ? { ...s, search: '' } : s)); }}
            onKeyDown={(e) => { if (e.key === 'Enter') setQ((s) => ({ ...s, search: draft.trim() })); }} />
          <select aria-label="Status filter" disabled={dirty} className={cn(controlClass, 'w-40')} value={q.status} onChange={(e) => setQ((s) => ({ ...s, status: e.target.value }))}>
            <option value="live">Not retired</option>
            <option value="all">All statuses</option>
            {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <label className="inline-flex items-center gap-2 text-130">
            <input type="checkbox" disabled={dirty} checked={q.warnings} onChange={(e) => setQ((s) => ({ ...s, warnings: e.target.checked }))} />Has warnings
          </label>
          {entity && <ExportButton key={`${modelCode}/${entityCode}`} source={memberSource(entity, currentQuery())} disabled={dirty} />}
          {entity && <ReleasesButton key={`rel:${modelCode}/${entityCode}`} modelCode={modelCode} entity={entity} disabled={dirty} />}
          {mayEdit && <ImportWizard key={entityKey} modelCode={modelCode} entity={entity} disabled={dirty || !!locked} onImported={() => setImports((n) => n + 1)} />}
          {dirty && (
            <div className="ml-auto flex items-center gap-2">
              <span role="status" className="tabular text-200 text-muted-foreground">{formatInt(changed)} {changed === 1 ? 'row' : 'rows'} changed</span>
              <Button size="sm" busy={saving} disabled={!!locked} title={locked ?? undefined} onClick={() => void saveAll()}>{approval ? `Submit ${formatInt(changed)} for approval` : 'Save all'}</Button>
              <Button size="sm" variant="ghost" disabled={saving} onClick={discard}>Discard</Button>
            </div>
          )}
        </div>
      </div>
      {rulesChanged(entity) && <Notice tone="info" className="mx-4 mt-3">Rules changed since the last validate all</Notice>}
      {saveError && <p role="alert" className="px-4 py-3 text-130 text-destructive">{saveError}</p>}
      {error && <p role="alert" className="px-4 py-3 text-130 text-destructive">Members could not load: {error}</p>}
      {page === null && !error && <div className="px-4 py-3"><LoadingState label="Loading members…" /></div>}
      {page && (
        <>
        <div aria-busy={fetching || undefined} onPaste={onPaste} className="min-h-0 flex-1 transition-opacity duration-[120ms] aria-busy:opacity-60">
          <AgGridReact<MemberRow>
            ref={grid}
            theme={gridTheme}
            rowData={page.rows}
            columnDefs={columns}
            getRowId={(p) => p.data.id}
            rowClassRules={rowClassRules}
            containerStyle={{ height: '100%' }}
            suppressColumnVirtualisation
            animateRows={false} // DESIGN.md: motion is colour transitions and the button press only
            stopEditingWhenCellsLoseFocus
            tabToNextCell={() => false /* Tab leaves the grid; arrows move inside it */}
            onSortChanged={onSortChanged}
            // On editable cells Enter and double-click start editing (AG Grid default); elsewhere they open the member.
            onCellDoubleClicked={(e) => { if (e.data && !e.column.isCellEditable(e.node)) open(e.data.code); }}
            onCellKeyDown={(e) => {
              if ((e.event as KeyboardEvent | undefined)?.key === 'Enter' && e.data && 'column' in e && !e.column.isCellEditable(e.node)) open(e.data.code);
            }}
            overlayNoRowsTemplate={q.search ? 'No members match this search.' : 'No members yet.'}
          />
        </div>
        {Object.keys(rowErrors).length > 0 && (
          <div role="alert" className="max-h-40 overflow-y-auto border-t border-border px-4 py-2 text-130">
          <ul aria-label="Rows not saved" className="flex flex-col gap-1">
            {Object.entries(rowErrors).flatMap(([code, errs]) => errs.map((x, i) => (
              <li key={`${code}-${i}`} className="flex items-center gap-2">
                <CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />
                <span>{code} · {x.field === null ? 'Row' : x.field === 'name' ? 'Name' : entity.attributes.find((a) => a.code === x.field)?.name ?? x.field}: {x.message}</span>
                <Button size="sm" variant="ghost" onClick={() => goToCell(code, errorCol(x))}>Go to cell</Button>
                {x.code === 'conflict' && <Button size="sm" variant="secondary" onClick={() => void reloadRow(code)}>Reload row</Button>}
              </li>
            )))}
          </ul>
          </div>
        )}
        <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-200 text-muted-foreground">
          <span role="status" className="tabular">{formatInt(page.rows.length)} shown{page.total !== undefined && ` of ${formatInt(page.total)} ${page.total === 1 ? 'member' : 'members'}`}{skipped > 0 && ` · ${formatInt(skipped)} ${skipped === 1 ? 'line' : 'lines'} skipped: not loaded`}</span>
          {page.nextCursor && page.rows.length < MAX_LOADED && <Button variant="secondary" size="sm" busy={busy} onClick={() => void loadMore()}>Load more</Button>}
          {page.nextCursor && page.rows.length >= MAX_LOADED && <span>Showing the first 5,000. Search or filter to narrow the list.</span>}
        </div>
        </>
      )}
    </div>
  );
}
