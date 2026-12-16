import { useEffect, useId, useRef, useState } from 'react';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import type { EntityDto, FieldError, ImportChange, ImportRow, ValidationIssue } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { cn } from '@/lib/utils';
import { issueText } from '../form';
import { chunk } from '../grid-edit';
import { formatRoute } from '../route';
import { Button, controlClass, DataTable, Dialog, formatInt, Notice, StageStrip } from '@/ui';
import { autoMap, failedRowsCsv, isoDate, mappingErrors, toImportRows, type Target } from './mapping';
import { parseFile, type Sheet } from './parse';

const CHUNK = 500; // previewImport and importMembers refuse more rows per call
const STAGES = [{ id: 'file', label: 'File' }, { id: 'map', label: 'Map columns' }, { id: 'preview', label: 'Preview' }, { id: 'done', label: 'Done' }];
type Step = 'file' | 'map' | 'preview' | 'done';
type Action = 'create' | 'update' | 'unchanged' | 'error';
type Checked = { line: number; code: string; row?: ImportRow; action: Action; baseVersion: number | null; changes: ImportChange[]; errors: FieldError[]; duplicates?: string[]; duplicatesUnchecked?: true; warnings?: ValidationIssue[] };
type Outcome = { created: number; updated: number; requested: number; failures: Map<number, string>; sent: number; total: number; error: string | null; failedCall?: boolean };
type Progress = { verb: 'Checking' | 'Importing'; n: number; total: number };

const ACTION_LABEL: Record<Action, string> = { create: 'Create', update: 'Update', unchanged: 'No change', error: 'Error' };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const targetValue = (t: Target) => (t.kind === 'attr' ? `attr:${t.code}` : t.kind);
const toTarget = (v: string): Target => (v.startsWith('attr:') ? { kind: 'attr', code: v.slice(5) } : { kind: v as 'ignore' | 'code' | 'name' | 'version' });
const show = (v: unknown) => (v instanceof Date ? isoDate(v) : String(v));
const sample = (sheet: Sheet, c: number) => {
  const v = sheet.rows.map((r) => r[c]).find((x) => x != null && String(x).trim() !== '');
  return v == null ? '' : show(v);
};

/** "Import" toolbar button and its wizard: file, map columns, preview, import, done. */
export function ImportWizard({ modelCode, entity, disabled, onImported }: {
  modelCode: string; entity: EntityDto; disabled?: boolean;
  /** Called on close when any row was imported or submitted. */
  onImported: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>Import</Button>
      {open && <Wizard modelCode={modelCode} entity={entity} onClose={(imported) => { setOpen(false); if (imported) onImported(); }} />}
    </>
  );
}

function Wizard({ modelCode, entity, onClose }: { modelCode: string; entity: EntityDto; onClose: (imported: boolean) => void }) {
  const approval = entity.editMode === 'approval';
  const where = { modelCode, entityCode: entity.code };
  const inputId = useId();
  const [step, setStep] = useState<Step>('file');
  const [file, setFile] = useState<{ name: string; sheet: Sheet } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [targets, setTargets] = useState<Target[]>([]);
  const [checked, setChecked] = useState<Checked[] | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [callError, setCallError] = useState<string | null>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const alive = useRef(true);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []); // closing or leaving stops after the current chunk

  const fieldName = (f: string) => (f === 'code' ? 'Code' : f === 'name' ? 'Name' : f === 'version' ? 'Version' : entity.attributes.find((a) => a.code === f)?.name ?? f);
  const describe = (errors: FieldError[]) => errors.map((e) => (e.field ? `${fieldName(e.field)}: ${e.message}` : e.message)).join('; ');

  async function pick(f: File | undefined) {
    if (!f) return;
    setFile(null); setFileError(null);
    try {
      const sheet = await parseFile(f);
      if (!alive.current) return;
      setFile({ name: f.name, sheet });
      setTargets(autoMap(sheet.headers, entity));
    } catch (e) {
      if (alive.current) setFileError(message(e));
    }
  }

  const n = file?.sheet.rows.length ?? 0;
  const fileProblem = !file ? null
    : n === 0 || file.sheet.headers.every((h) => h.trim() === '') ? 'The file has no rows to import'
    : approval && n > 500 ? 'Split the file: at most 500 rows on entities that need approval'
    : n > 10_000 ? `This file has ${formatInt(n)} rows; import at most 10,000 at a time`
    : null;
  const mapErrors = mappingErrors(targets);

  async function check() {
    if (!file) return;
    setStep('preview'); setChecked(null); setCallError(null); setErrorsOnly(false);
    const { rows, errors } = toImportRows(file.sheet, targets, entity);
    const out: Checked[] = errors.map((e) => ({ line: e.line, code: e.code, action: 'error', baseVersion: null, changes: [], errors: e.errors }));
    setProgress({ verb: 'Checking', n: 0, total: rows.length });
    try {
      for (const part of chunk(rows, CHUNK)) {
        const res = await mdm('previewImport', { ...where, rows: part.map((p) => p.row) });
        if (!alive.current) return;
        if (!res.ok) { setCallError(`Rows could not be checked: ${describe(res.errors)}`); return; }
        // results come back in the order sent, so each maps to its spreadsheet line by position
        res.value.forEach((r, i) => {
          const { line, row } = part[i];
          out.push(r.action === 'error'
            ? { line, code: row.code, row, action: 'error', baseVersion: null, changes: [], errors: r.errors }
            : { line, code: row.code, row, action: r.action, baseVersion: r.baseVersion, changes: r.changes, errors: [], duplicates: r.duplicates, duplicatesUnchecked: r.duplicatesUnchecked, warnings: r.warnings });
        });
        setProgress((p) => p && { ...p, n: p.n + part.length });
      }
      setChecked(out.sort((a, b) => a.line - b.line));
    } catch (e) {
      if (alive.current) setCallError(`Rows could not be checked: ${message(e)}`);
    } finally {
      if (alive.current) setProgress(null);
    }
  }

  async function commit() {
    if (!checked) return;
    const send = checked.filter((c) => c.action === 'create' || c.action === 'update');
    const o: Outcome = { created: 0, updated: 0, requested: 0, failures: new Map(), sent: 0, total: send.length, error: null };
    for (const c of checked) if (c.action === 'error') o.failures.set(c.line, describe(c.errors));
    let batchId: string | undefined;
    stop.current = false; setStopping(false);
    setProgress({ verb: 'Importing', n: 0, total: send.length });
    for (const part of chunk(send, CHUNK)) {
      try {
        const rows = part.map((c) => ({ ...c.row!, expectedVersion: c.baseVersion }));
        const res = await mdm('importMembers', { ...where, rows, ...(batchId ? { batchId } : {}) });
        if (!res.ok) { o.error = `Import stopped: ${describe(res.errors)}`; break; }
        batchId ??= res.value.batchId ?? undefined;
        res.value.rows.forEach((r, i) => { if (r.ok) o[r.action]++; else o.failures.set(part[i].line, describe(r.errors)); });
        o.sent += part.length;
      } catch (e) {
        o.error = `Import stopped: ${message(e)}`;
        o.failedCall = true; // the server may have committed part of this chunk
        break;
      }
      if (!alive.current || stop.current) break;
      setProgress((p) => p && { ...p, n: o.sent });
    }
    if (!alive.current) return;
    setProgress(null); setOutcome(o); setStep('done');
  }

  const importing = progress?.verb === 'Importing';
  const imported = !!outcome && outcome.created + outcome.updated + outcome.requested > 0;
  const close = () => {
    if (!importing) { onClose(imported); return; }
    // During an import, Cancel stops it first; a native close (Chrome's second Escape) is undone so the run stays visible.
    const dialog = body.current?.closest('dialog');
    if (dialog && !dialog.open) dialog.showModal();
  };

  function downloadFailed() {
    if (!file || !outcome) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([failedRowsCsv(file.sheet, outcome.failures)], { type: 'text/csv;charset=utf-8' }));
    a.download = `${modelCode}_${entity.code}_failed.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const counts = checked && Object.fromEntries((['create', 'update', 'unchanged', 'error'] as Action[]).map((k) => [k, checked.filter((c) => c.action === k).length])) as Record<Action, number> | null;
  const toSend = counts ? counts.create + counts.update : 0;
  const duplicates = checked ? checked.filter((c) => c.duplicates?.length).length : 0;
  const stageIndex = STAGES.findIndex((s) => s.id === step);
  const scrollBox = 'max-h-[50vh] overflow-auto border border-border';

  const footer = {
    file: <>
      <Button variant="secondary" onClick={close}>Cancel</Button>
      <Button disabled={!file || !!fileProblem} onClick={() => setStep('map')}>Next</Button>
    </>,
    map: <>
      <Button variant="secondary" onClick={() => setStep('file')}>Back</Button>
      <Button disabled={mapErrors.length > 0} onClick={() => void check()}>Next</Button>
    </>,
    preview: importing ? <Button variant="secondary" busy={stopping} onClick={() => { stop.current = true; setStopping(true); }}>Cancel</Button> : <>
      <Button variant="secondary" disabled={!!progress} onClick={() => setStep('map')}>Back</Button>
      <Button disabled={!checked || toSend === 0} onClick={() => void commit()}>
        {approval ? `Submit ${formatInt(toSend)} for approval` : `Import ${formatInt(toSend)} ${toSend === 1 ? 'row' : 'rows'}`}
      </Button>
    </>,
    done: <>
      {outcome && outcome.failures.size > 0 && <Button variant="secondary" onClick={downloadFailed}>Download failed rows</Button>}
      <Button onClick={close}>Close</Button>
    </>,
  }[step];

  return (
    <Dialog open wide onClose={close} title="Import members" footer={footer}>
      <div ref={body} className="flex flex-col gap-3"
        onDragOver={(e) => { if (step === 'file') e.preventDefault(); }}
        onDrop={(e) => { if (step !== 'file') return; e.preventDefault(); void pick(e.dataTransfer.files[0]); }}>
        <StageStrip label="Import steps" stages={STAGES} current={step} done={STAGES.slice(0, stageIndex).map((s) => s.id)}
          reachable={STAGES[stageIndex + 1] ? [STAGES[stageIndex + 1].id] : []} />

        {step === 'file' && <>
          <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-dashed border-input px-4 py-6">
            <label htmlFor={inputId} className="font-semibold">Choose or drop a .xlsx or .csv file</label>
            <input id={inputId} type="file" accept=".xlsx,.csv" className="text-130"
              onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
            <p className="text-200 text-muted-foreground">The first row is the header. At most {approval ? '500' : '10,000'} rows{approval ? ' on entities that need approval' : ''}.</p>
          </div>
          {file && <p className="tabular"><span className="font-semibold">{file.name}</span> · {formatInt(n)} {n === 1 ? 'row' : 'rows'}</p>}
          {fileError && <Notice tone="danger">{fileError}</Notice>}
          {fileProblem && <Notice tone="danger">{fileProblem}</Notice>}
          {file?.sheet.warning && <Notice tone="warning">{file.sheet.warning}</Notice>}
        </>}

        {step === 'map' && file && <>
          {mapErrors.length > 0 && <Notice tone="danger">{mapErrors.map((m) => <p key={m}>{m}</p>)}</Notice>}
          <div className={scrollBox}>
            <DataTable caption="Column mapping" columns={[{ key: 'header', header: 'Column' }, { key: 'sample', header: 'Sample' }, { key: 'target', header: 'Maps to' }]}
              rows={file.sheet.headers.map((h, i) => {
                const label = h.trim() || `Column ${i + 1}`;
                return {
                  header: label,
                  sample: <span className="text-muted-foreground">{sample(file.sheet, i)}</span>,
                  target: (
                    <select aria-label={`Map column ${label}`} className={cn(controlClass, 'w-56')} value={targetValue(targets[i])}
                      onChange={(e) => setTargets((ts) => ts.map((t, j) => (j === i ? toTarget(e.target.value) : t)))}>
                      <option value="ignore">Ignore</option>
                      <option value="code">Code</option>
                      <option value="name">Name</option>
                      <option value="version">Version</option>
                      {entity.attributes.filter((a) => a.access === 'write').map((a) => <option key={a.code} value={`attr:${a.code}`}>{a.name}</option>)}
                    </select>
                  ),
                };
              })} />
          </div>
        </>}

        {step === 'preview' && <>
          {progress && <p role="status" className="tabular text-muted-foreground">{`${progress.verb} ${formatInt(progress.n)} of ${formatInt(progress.total)}…`}</p>}
          {callError && <Notice tone="danger">{callError}</Notice>}
          {checked && counts && <>
            <div className="flex flex-wrap items-center gap-3">
              <p className="tabular font-semibold">{`${formatInt(counts.create)} create · ${formatInt(counts.update)} update · ${formatInt(counts.unchanged)} no change · ${formatInt(counts.error)} errors${duplicates ? ` · ${formatInt(duplicates)} possible duplicates` : ''}`}</p>
              <label className="ml-auto inline-flex items-center gap-2">
                <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} />Show errors only
              </label>
            </div>
            <div className={scrollBox}>
              <DataTable caption="Preview"
                columns={[{ key: 'line', header: 'Line', align: 'right' }, { key: 'code', header: 'Code' }, { key: 'action', header: 'Action' }, { key: 'details', header: 'Changes or errors' }]}
                rows={checked.filter((c) => !errorsOnly || c.action === 'error').map((c) => ({
                  line: formatInt(c.line),
                  code: c.code,
                  action: c.action === 'error'
                    ? <span className="inline-flex items-center gap-1"><CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />Error</span>
                    : ACTION_LABEL[c.action],
                  details: c.action === 'error'
                    ? <div>{c.errors.map((e, i) => <div key={i}>{describe([e])}</div>)}</div>
                    : <div>{c.changes.map((ch) => <div key={ch.field}>{`${fieldName(ch.field)}: ${ch.from === null ? '–' : String(ch.from)} → ${String(ch.to)}`}</div>)}
                      {!!c.duplicates?.length && <div className="inline-flex items-center gap-1"><TriangleAlert aria-hidden className="size-3.5 shrink-0 text-status-draft" />{`Possible duplicate of ${c.duplicates.join(', ')}`}</div>}
                      {c.duplicatesUnchecked && <div className="text-muted-foreground">Not checked for duplicates</div>}
                      {c.warnings?.map((w, i) => <div key={i} className="inline-flex items-center gap-1"><TriangleAlert aria-hidden className="size-3.5 shrink-0 text-status-draft" />{issueText(w, entity.attributes)}</div>)}</div>,
                }))} />
            </div>
          </>}
        </>}

        {step === 'done' && outcome && <>
          <p role="status" className="tabular font-semibold">
            {`${formatInt(outcome.created)} created · ${formatInt(outcome.updated)} updated · ${formatInt(outcome.requested)} submitted for approval · ${formatInt(outcome.failures.size)} failed`}
          </p>
          {outcome.error && <Notice tone="danger">{outcome.error}</Notice>}
          {outcome.sent < outcome.total && (
            <Notice tone="warning">{`Stopped after ${formatInt(outcome.sent)} of ${formatInt(outcome.total)} rows; ${outcome.failedCall
              ? 'the rest may not have been imported. Import the file again — rows already in show as No change'
              : 'the rest were not imported'}`}</Notice>
          )}
          {approval && (
            <p><a href={formatRoute({ view: 'requests', tab: 'mine' })} className="font-semibold text-brand-foreground underline-offset-2 hover:underline">Open the inbox</a></p>
          )}
        </>}
      </div>
    </Dialog>
  );
}
