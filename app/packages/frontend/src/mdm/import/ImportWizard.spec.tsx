import { fireEvent, render, screen, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityDto, ImportCommitRow, ImportPreviewRow, ImportResult, ImportRow, Result } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { catalogFixture } from '../fixtures';
import { ImportWizard } from './ImportWizard';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const customer = () => catalogFixture().models[0].entities.find((e) => e.code === 'Customer')!;
const approval = (): EntityDto => ({ ...customer(), editMode: 'approval', canWrite: false, canSubmit: true });

type PreviewFn = (r: ImportRow) => ImportPreviewRow;
const createAll: PreviewFn = (r) => ({ code: r.code, action: 'create', baseVersion: null, changes: [] });
const okAll = (batchId: string | null = null) => (rows: ImportCommitRow[]): Result<ImportResult> =>
  ({ ok: true, value: { batchId, rows: rows.map((r) => ({ code: r.code, ok: true, action: r.expectedVersion === null ? 'created' : 'updated' })) } });

function server(preview: PreviewFn, commit: (rows: ImportCommitRow[]) => Result<ImportResult> | Promise<Result<ImportResult>>) {
  mdmMock.mockImplementation((async (fn: string, input: { rows: never[] }) => {
    if (fn === 'previewImport') return { ok: true, value: (input.rows as ImportRow[]).map(preview) };
    if (fn === 'importMembers') return commit(input.rows as ImportCommitRow[]);
    throw new Error(`unexpected ${fn}`);
  }) as never);
}
const calls = (fn: string) => mdmMock.mock.calls.filter((c) => c[0] === fn).map((c) => c[1] as { rows: unknown[]; batchId?: string });

const csvFile = (text: string) => new File([text], 'members.csv', { type: 'text/csv' });
const manyRows = (n: number) => ['Code,Name', ...Array.from({ length: n }, (_, i) => `C${i + 1},Name ${i + 1}`)].join('\n');

function open(entity: EntityDto) {
  const onImported = vi.fn();
  const view = render(<ImportWizard modelCode="crm" entity={entity} onImported={onImported} />);
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  return { ...view, onImported };
}
async function upload(text: string) {
  fireEvent.change(screen.getByLabelText(/choose or drop/i), { target: { files: [csvFile(text)] } });
  await screen.findByText('members.csv');
}
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }));

describe('ImportWizard', () => {
  let blobs: Blob[];
  let downloads: string[];
  beforeEach(() => {
    mdmMock.mockReset();
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    blobs = []; downloads = [];
    URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return 'blob:x'; });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
  });

  it('imports a file end to end and offers the failed rows', async () => {
    server((r) => (r.code === 'C1' ? createAll(r)
      : r.code === 'C2' ? { code: 'C2', action: 'update', baseVersion: 4, changes: [{ field: 'segment', from: 'SMB', to: 'Enterprise' }] }
      : { code: r.code, action: 'unchanged', baseVersion: 2, changes: [] }), okAll());
    const { container, onImported } = open(customer());
    expect(screen.getByRole('dialog', { name: 'Import members' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Import steps' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    await upload('Code,Name,Segment\nC1,New one,SMB\nC2,Changed,Enterprise\nC3,Same,SMB\n,No code,SMB\n');
    expect(await axe(container)).toHaveNoViolations();
    next();

    expect(screen.getByRole('combobox', { name: 'Map column Segment' })).toHaveValue('attr:segment');
    expect(screen.getByRole('combobox', { name: 'Map column Code' })).toHaveValue('code');
    expect(await axe(container)).toHaveNoViolations();
    next();

    expect(await screen.findByText('1 create · 1 update · 1 no change · 1 errors')).toBeVisible();
    expect(screen.getByText('Segment: SMB → Enterprise')).toBeVisible();
    expect(screen.getByText('Code: Code is empty')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show errors only' }));
    expect(screen.queryByText('Segment: SMB → Enterprise')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Import 2 rows' }));
    expect(await screen.findByText('1 created · 1 updated · 0 submitted for approval · 1 failed')).toBeVisible();
    expect(calls('importMembers')).toHaveLength(1);
    expect(calls('importMembers')[0]).toEqual({ modelCode: 'crm', entityCode: 'Customer', rows: [
      { code: 'C1', name: 'New one', values: { segment: 'SMB' }, expectedVersion: null },
      { code: 'C2', name: 'Changed', values: { segment: 'Enterprise' }, expectedVersion: 4 },
    ] });
    expect(screen.queryByRole('link', { name: 'Open the inbox' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Download failed rows' }));
    expect(downloads).toEqual(['crm_Customer_failed.csv']);
    const text = await blobs[0].text();
    expect(text).toContain(',No code,SMB,Code: Code is empty');
    expect(text).not.toContain('C1');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('refuses an empty file', async () => {
    open(customer());
    await upload('Code,Name\n');
    expect(screen.getByText('The file has no rows to import')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('caps approval files at 500 rows and submits them as one batch', async () => {
    const { container } = open(approval());
    await upload(manyRows(501));
    expect(screen.getByText('Split the file: at most 500 rows on entities that need approval')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(await axe(container)).toHaveNoViolations();

    server((r) => (r.code === 'C3' ? { code: 'C3', action: 'unchanged', baseVersion: 1, changes: [] } : createAll(r)),
      (rows) => ({ ok: true, value: { batchId: 'b1', rows: rows.map((r) => ({ code: r.code, ok: true, action: 'requested' })) } }));
    await upload(manyRows(3));
    next(); next();
    fireEvent.click(await screen.findByRole('button', { name: 'Submit 2 for approval' }));
    expect(await screen.findByText('0 created · 0 updated · 2 submitted for approval · 0 failed')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open the inbox' })).toHaveAttribute('href', '#/requests/mine');
    expect(screen.queryByRole('button', { name: 'Download failed rows' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('checks and imports in chunks of 500, threading the batch id', async () => {
    server(createAll, okAll('b1'));
    open(customer());
    await upload(manyRows(600));
    next(); next();
    fireEvent.click(await screen.findByRole('button', { name: 'Import 600 rows' }));
    expect(await screen.findByText('600 created · 0 updated · 0 submitted for approval · 0 failed')).toBeVisible();
    expect(calls('previewImport').map((c) => c.rows.length)).toEqual([500, 100]);
    const commits = calls('importMembers');
    expect(commits.map((c) => [c.rows.length, c.batchId])).toEqual([[500, undefined], [100, 'b1']]);
  });

  it('maps results back to spreadsheet lines by position', async () => {
    server(createAll, (rows) => ({ ok: true, value: { batchId: null, rows: rows.map((r, i) => (i === 1
      ? { code: r.code, ok: false, errors: [{ field: null, code: 'conflict', message: 'Changed meanwhile' }] }
      : { code: r.code, ok: true, action: 'created' })) } }));
    open(customer());
    await upload('Code,Name\nC1,A\n\nC2,B\n');
    next(); next();
    fireEvent.click(await screen.findByRole('button', { name: 'Import 2 rows' }));
    await screen.findByText('1 created · 0 updated · 0 submitted for approval · 1 failed');
    fireEvent.click(screen.getByRole('button', { name: 'Download failed rows' }));
    expect(await blobs[0].text()).toContain('C2,B,Changed meanwhile');
  });

  it('cancel stops after the current chunk', async () => {
    let release!: (v: Result<ImportResult>) => void;
    server(createAll, (rows) => new Promise((r) => { release = (v) => r(v); void rows; }));
    const { container } = open(customer());
    await upload(manyRows(600));
    next(); next();
    fireEvent.click(await screen.findByRole('button', { name: 'Import 600 rows' }));
    expect(await screen.findByText('Importing 0 of 600…')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    release(okAll()(calls('importMembers')[0].rows as ImportCommitRow[]));
    expect(await screen.findByText('Stopped after 500 of 600 rows; the rest were not imported')).toBeVisible();
    expect(screen.getByText('500 created · 0 updated · 0 submitted for approval · 0 failed')).toBeVisible();
    expect(calls('importMembers')).toHaveLength(1);
  });

  it('says the rest may be in when an import call fails', async () => {
    let n = 0;
    server(createAll, (rows) => { if (n++) throw new Error('timeout'); return okAll()(rows); });
    open(customer());
    await upload(manyRows(600));
    next(); next();
    fireEvent.click(await screen.findByRole('button', { name: 'Import 600 rows' }));
    expect(await screen.findByText('Stopped after 500 of 600 rows; the rest may not have been imported. Import the file again — rows already in show as No change')).toBeVisible();
    expect(screen.getByText('Import stopped: timeout')).toBeVisible();
  });

  it('re-opens when the browser closes the dialog during an import', async () => {
    let release!: (v: Result<ImportResult>) => void;
    server(createAll, () => new Promise((r) => { release = r; }));
    const { onImported } = open(customer());
    await upload(manyRows(2));
    next(); next();
    fireEvent.click(await screen.findByRole('button', { name: 'Import 2 rows' }));
    await screen.findByText('Importing 0 of 2…');
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    dialog.close(); // native close, e.g. Chrome's second Escape
    fireEvent(dialog, new Event('close'));
    expect(dialog).toHaveAttribute('open');
    release(okAll()(calls('importMembers')[0].rows as ImportCommitRow[]));
    expect(await screen.findByText('2 created · 0 updated · 0 submitted for approval · 0 failed')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('blocks Next while the mapping has errors', async () => {
    const { container } = open(customer());
    await upload('Code,Name\nC1,A\n');
    next();
    fireEvent.change(screen.getByRole('combobox', { name: 'Map column Code' }), { target: { value: 'ignore' } });
    expect(screen.getByText('Map one column to Code')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getAllByRole('combobox')).toHaveLength(2);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('flags possible duplicates in the preview without holding them back', async () => {
    server((r) => (r.code === 'C1' ? { ...createAll(r), duplicates: ['A1', 'B2'] }
      : r.code === 'C2' ? { code: 'C2', action: 'update', baseVersion: 1, changes: [], duplicates: ['C9'] } : createAll(r)), okAll());
    const { container } = open(customer());
    await upload('Code,Name\nC1,A\nC2,B\nC3,C\n');
    next(); next();
    expect(await screen.findByText('2 create · 1 update · 0 no change · 0 errors · 2 possible duplicates')).toBeVisible();
    expect(screen.getByText('Possible duplicate of A1, B2')).toBeVisible();
    expect(screen.getByText('Possible duplicate of C9')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Import 3 rows' })).toBeEnabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists rule warnings per row in the preview', async () => {
    server((r) => (r.code === 'C1' ? { ...createAll(r), warnings: [
      { ruleId: 'b1', ruleName: 'Segment set', field: 'segment', template: '{field} is required', params: { field: 'segment', rule: 'Segment set' } },
    ] } : createAll(r)), okAll());
    const { container } = open(customer());
    await upload('Code,Name\nC1,A\nC2,B\n');
    next(); next();
    expect(await screen.findByText('Segment set: Segment is required')).toBeVisible();
    expect(screen.getAllByText(/is required/)).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows Not checked for duplicates', async () => {
    server((r) => (r.code === 'C1' ? { ...createAll(r), duplicatesUnchecked: true } : createAll(r)), okAll());
    open(customer());
    await upload('Code,Name\nC1,A\nC2,B\n');
    next(); next();
    expect(await screen.findByText('Not checked for duplicates')).toBeVisible();
    expect(screen.getAllByText('Not checked for duplicates')).toHaveLength(1);
  });
});
