import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getGridApi } from 'ag-grid-community';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberQuery } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { catalogFixture, lockedCatalogFixture, memberFixture, requestFixture } from './fixtures';
import { formatDecimal, formatInt } from '@/ui';
import { MemberList } from './MemberList';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const lastQuery = () => mdmMock.mock.calls.filter((c) => c[0] === 'queryMembers').at(-1)?.[1];
const renderList = () => render(<MemberList catalog={catalogFixture()} modelCode="crm" entityCode="Customer" />);

describe('MemberList', () => {
  beforeEach(() => {
    mdmMock.mockReset();
    mdmMock.mockResolvedValue({ rows: [memberFixture('C1'), memberFixture('C2')], nextCursor: null });
  });

  it('searches on Enter', async () => {
    const { container } = renderList();
    expect(await screen.findByText('C1', {}, { timeout: 5000 })).toBeVisible(); // first grid mount is slow in jsdom
    const box = screen.getByRole('searchbox', { name: /search/i });
    fireEvent.change(box, { target: { value: 'acme' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(lastQuery()).toMatchObject({ modelCode: 'crm', entityCode: 'Customer', search: 'acme' }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('announces the row count, and shows when a new query is running', async () => {
    const { container } = renderList();
    await screen.findByText('C1');
    expect(screen.getByRole('status')).toHaveTextContent('2 shown');
    mdmMock.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.change(screen.getByRole('combobox', { name: 'Status filter' }), { target: { value: 'all' } });
    await waitFor(() => expect(container.querySelector('[aria-busy="true"]')).not.toBeNull());
  });

  it('does not stay busy when a new query fails', async () => {
    const { container } = renderList();
    await screen.findByText('C1');
    mdmMock.mockRejectedValueOnce(new Error('offline'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Status filter' }), { target: { value: 'all' } });
    expect(await screen.findByText(/members could not load/i)).toBeVisible();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('drops the search when the box is cleared', async () => {
    renderList();
    await screen.findByText('C1');
    const box = screen.getByRole('searchbox', { name: /search/i });
    fireEvent.change(box, { target: { value: 'acme' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(lastQuery()).toMatchObject({ search: 'acme' }));
    fireEvent.change(box, { target: { value: '' } });
    await waitFor(() => expect(lastQuery()).not.toHaveProperty('search'));
  });

  it('sorts on the server when a header is clicked', async () => {
    renderList();
    await screen.findByText('C1');
    fireEvent.click(screen.getByText('Revenue'));
    await waitFor(() => expect(lastQuery()).toMatchObject({ orderBy: [{ field: 'revenue', dir: 'asc' }] }));
    expect(lastQuery()).not.toHaveProperty('after');
  });

  it('loads more pages until there is no cursor', async () => {
    mdmMock.mockResolvedValueOnce({ rows: [memberFixture('C1')], nextCursor: 'cur1' })
      .mockResolvedValueOnce({ rows: [memberFixture('C2')], nextCursor: null });
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /load more/i }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ after: 'cur1' }));
    expect(await screen.findByText('C2')).toBeVisible();
    expect(screen.getByText('C1')).toBeVisible();
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull();
  });

  it('counts one member in the singular', async () => {
    mdmMock.mockResolvedValue({ rows: [memberFixture('C1')], nextCursor: null, total: 1 });
    renderList();
    await screen.findByText('C1');
    expect(screen.getByRole('status')).toHaveTextContent('1 shown of 1 member');
    expect(screen.getByRole('status')).not.toHaveTextContent('members');
  });

  it('shows the total', async () => {
    mdmMock.mockResolvedValue({ rows: [memberFixture('C1')], nextCursor: 'c', total: 12345 });
    renderList();
    await screen.findByText('C1');
    expect(screen.getByRole('status')).toHaveTextContent(`${formatInt(12345)} members`);
  });

  it('stops loading at 5,000 rows and asks to refine', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => memberFixture(`C${i}`));
    mdmMock.mockResolvedValue({ rows, nextCursor: 'c', total: 9000 });
    renderList();
    expect(await screen.findByText('Showing the first 5,000. Search or filter to narrow the list.', {}, { timeout: 5000 })).toBeVisible();
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull();
  });

  it('offers "New member" only to writers', async () => {
    const { unmount } = renderList();
    expect(await screen.findByRole('link', { name: /new member/i })).toHaveAttribute('href', '#/m/crm/e/Customer/new');
    unmount();
    render(<MemberList catalog={catalogFixture(false)} modelCode="crm" entityCode="Customer" />);
    await screen.findByText('C1');
    expect(screen.queryByRole('link', { name: /new member/i })).toBeNull();
  });

  it('offers Import to writers or submitters only', async () => {
    const { unmount } = renderList();
    expect(await screen.findByRole('button', { name: 'Import' })).toBeEnabled();
    unmount();
    const { unmount: unmount2 } = render(<MemberList catalog={catalogFixture(false)} modelCode="crm" entityCode="Customer" />);
    await screen.findByText('C1');
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    unmount2();
    const approval = catalogFixture(false);
    Object.assign(approval.models[0].entities[1], { editMode: 'approval', canSubmit: true });
    render(<MemberList catalog={approval} modelCode="crm" entityCode="Customer" />);
    expect(await screen.findByRole('button', { name: 'Import' })).toBeEnabled();
  });

  it('reloads the page after rows were imported', async () => {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    const list = { rows: [memberFixture('C1')], nextCursor: null };
    mdmMock.mockImplementation((async (name: string) => (name === 'previewImport'
      ? { ok: true, value: [{ code: 'C9', action: 'create', baseVersion: null, changes: [] }] }
      : name === 'importMembers' ? { ok: true, value: { batchId: null, rows: [{ code: 'C9', ok: true, action: 'created' }] } }
      : list)) as never);
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    fireEvent.change(screen.getByLabelText(/choose or drop/i), { target: { files: [new File(['Code\nC9\n'], 'a.csv')] } });
    await screen.findByText('a.csv');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import 1 row' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(mdmMock.mock.calls.filter((c) => c[0] === 'queryMembers')).toHaveLength(2));
  });

  it('shows status as dot plus word and greys retired rows', async () => {
    mdmMock.mockResolvedValue({ rows: [memberFixture('C1'), memberFixture('C3', { status: 'retired' })], nextCursor: null });
    renderList();
    await screen.findByText('C3');
    const status = document.querySelector('.ag-row[row-id="id-C1"] [col-id="status"]')!;
    expect(status).toHaveTextContent('Active');
    expect(status.querySelector('[aria-hidden]')).not.toBeNull();
    expect(screen.getByText('C3').closest('.ag-row')).toHaveClass('is-retired');
    expect(screen.getByText('C1').closest('.ag-row')).not.toHaveClass('is-retired');
  });

  it('shows rule outcomes with an issue count on rows with warnings', async () => {
    const issue = { ruleId: 'b1', ruleName: 'R', field: 'segment', template: '{field} is required', params: { field: 'segment', rule: 'R' } };
    mdmMock.mockResolvedValue({ rows: [
      memberFixture('C1', { validationStatus: 'warnings', validationIssues: [issue, issue] }),
      memberFixture('C2', { validationStatus: 'valid' }),
      memberFixture('C3', { validationStatus: 'warnings', validationIssues: [issue, { ruleId: null, ruleName: null, field: null, template: '{n} more issues', params: { n: '4' } }] }),
    ], nextCursor: null });
    const { container } = renderList();
    await screen.findByText('C3');
    const cell = (code: string) => document.querySelector(`.ag-row[row-id="id-${code}"] [col-id="validationStatus"]`)!;
    expect(cell('C1')).toHaveTextContent('2 issues');
    expect(cell('C2')).toHaveTextContent('Valid');
    expect(cell('C3')).toHaveTextContent('5 issues');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('filters to members with warnings', async () => {
    renderList();
    await screen.findByText('C1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Has warnings' }));
    await waitFor(() => expect((lastQuery() as MemberQuery).filters).toContainEqual({ field: 'validationStatus', op: 'eq', value: 'warnings' }));
  });

  it('tells administrators the stored outcomes are out of date', async () => {
    const catalog = catalogFixture();
    Object.assign(catalog.models[0].entities[1], { rulesChangedAt: '2026-12-15T10:00:00Z', rulesValidatedAt: null });
    render(<MemberList catalog={catalog} modelCode="crm" entityCode="Customer" />);
    expect(await screen.findByText('Rules changed since the last validate all')).toBeVisible();
  });

  it('hides masked values, and does not sort by a field the caller cannot read everywhere', async () => {
    const catalog = catalogFixture();
    const revenue = catalog.models[0].entities[1].attributes.find((a) => a.code === 'revenue')!;
    revenue.filterable = false;
    mdmMock.mockResolvedValue({ rows: [memberFixture('C1', { masked: ['revenue'] }, { revenue: undefined as never })], nextCursor: null });
    const { container } = render(<MemberList catalog={catalog} modelCode="crm" entityCode="Customer" />);
    await screen.findByText('C1');
    const cell = document.querySelector('.ag-row[row-id="id-C1"] [col-id="revenue"]')!;
    expect(within(cell as HTMLElement).getByLabelText('hidden — no access')).toHaveTextContent('••••••');
    fireEvent.click(screen.getByText('Revenue'));
    fireEvent.click(screen.getByText('Segment'));
    await waitFor(() => expect(lastQuery()).toMatchObject({ orderBy: [{ field: 'segment', dir: 'asc' }] }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('marks the selected member', async () => {
    render(<MemberList catalog={catalogFixture()} modelCode="crm" entityCode="Customer" selectedCode="C2" />);
    await screen.findByText('C2');
    expect(screen.getByText('C2').closest('.ag-row')).toHaveClass('is-selected');
    expect(screen.getByText('C1').closest('.ag-row')).not.toHaveClass('is-selected');
  });

  it('replaces an updated row in place and refetches on a new reload token', async () => {
    const props = { catalog: catalogFixture(), modelCode: 'crm', entityCode: 'Customer' };
    const { rerender } = render(<MemberList {...props} reloadToken={0} />);
    await screen.findByText('Name C1');
    rerender(<MemberList {...props} reloadToken={0} updated={memberFixture('C1', { name: 'Renamed', version: 2 })} />);
    expect(await screen.findByText('Renamed')).toBeVisible();
    expect(screen.queryByText('Name C1')).toBeNull();
    expect(screen.getAllByText('C1')).toHaveLength(1);
    const queries = () => mdmMock.mock.calls.filter((c) => c[0] === 'queryMembers').length;
    expect(queries()).toBe(1);
    rerender(<MemberList {...props} reloadToken={1} />);
    await waitFor(() => expect(queries()).toBe(2));
  });

  describe('grid editing', () => {
    const rows = () => [memberFixture('C1'), memberFixture('C2')];
    const page = (r = rows()) => ({ rows: r, nextCursor: null });
    const cell = (code: string, col: string) => document.querySelector(`.ag-row[row-id="id-${code}"] [col-id="${col}"]`) as HTMLElement;
    const updateCalls = () => mdmMock.mock.calls.filter((c) => c[0] === 'updateMembers');
    /** Double-click opens the editor (AG Grid default; it checks detail === 2), then type + Enter. */
    async function editCell(code: string, col: string, value: string) {
      fireEvent.doubleClick(cell(code, col), { detail: 2 });
      const input = await waitFor(() => { const i = cell(code, col).querySelector('input'); expect(i).not.toBeNull(); return i!; });
      fireEvent.input(input, { target: { value } }); // the AG Grid editor reads its value on 'input'
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(cell(code, col).querySelector('input')).toBeNull());
    }
    function serve(handlers: Record<string, (input: never) => unknown>, list = page()) {
      mdmMock.mockImplementation((async (name: string, input: never) => (handlers[name] ? handlers[name](input) : list)) as never);
    }

    it('edits a cell and saves all', async () => {
      serve({ updateMembers: () => ({ ok: true, value: [{ code: 'C1', ok: true, member: memberFixture('C1', { version: 2 }, { segment: 'ENT' }) }] }) });
      renderList();
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      expect(screen.getByText('1 row changed')).toBeVisible();
      expect(cell('C1', 'segment')).toHaveClass('is-changed');
      fireEvent.click(screen.getByRole('button', { name: 'Save all' }));
      await waitFor(() => expect(updateCalls()).toHaveLength(1));
      expect(updateCalls()[0][1]).toEqual({ modelCode: 'crm', entityCode: 'Customer', channel: 'grid', rows: [{ code: 'C1', expectedVersion: 1, values: { segment: 'ENT' } }] });
      await waitFor(() => expect(screen.queryByText('1 row changed')).toBeNull());
      expect(cell('C1', 'segment')).toHaveTextContent('ENT');
      expect(cell('C1', 'segment')).not.toHaveClass('is-changed');
    });

    it('edits numbers as the grid shows them, so committing unchanged text changes nothing', async () => {
      serve({}, page([memberFixture('C1', {}, { revenue: '12.500' })]));
      renderList();
      await screen.findByText('C1', {}, { timeout: 5000 });
      fireEvent.doubleClick(cell('C1', 'revenue'), { detail: 2 });
      const input = await waitFor(() => { const i = cell('C1', 'revenue').querySelector('input'); expect(i).not.toBeNull(); return i!; });
      expect(input).toHaveValue(formatDecimal('12.500')); // de "12,500", not the raw "12.500" that would read as 12500
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(cell('C1', 'revenue').querySelector('input')).toBeNull());
      expect(screen.queryByText(/rows? changed/)).toBeNull();
    });

    it('keeps resized column widths across edits and discard', async () => {
      renderList();
      await screen.findByText('C1', {}, { timeout: 5000 });
      const api = getGridApi(document.querySelector('.ag-root-wrapper')?.parentElement)!;
      api.setColumnWidths([{ key: 'segment', newWidth: 333 }]);
      await editCell('C1', 'segment', 'ENT');
      expect(api.getColumn('segment')!.getActualWidth()).toBe(333);
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(screen.queryByText(/rows? changed/)).toBeNull());
      expect(api.getColumn('segment')!.getActualWidth()).toBe(333);
    });

    it('reverting a cell to its original value clears the change', async () => {
      renderList();
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      expect(screen.getByText('1 row changed')).toBeVisible();
      await editCell('C1', 'segment', 'SMB');
      expect(screen.queryByText(/rows? changed/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save all' })).toBeNull();
    });

    it('failed rows keep edits and list the error', async () => {
      serve({ updateMembers: () => ({ ok: true, value: [
        { code: 'C1', ok: true, member: memberFixture('C1', { version: 2 }, { segment: 'ENT' }) },
        { code: 'C2', ok: false, errors: [{ field: 'revenue', code: 'type', message: 'Expected a number' }] },
      ] }) });
      const { container } = renderList();
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      await editCell('C2', 'revenue', 'lots');
      expect(screen.getByText('2 rows changed')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Save all' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('C2 · Revenue: Expected a number');
      expect(screen.getByText('1 row changed')).toBeVisible();
      await waitFor(() => expect(cell('C2', 'revenue').querySelector('[aria-invalid="true"]')).not.toBeNull());
      expect(cell('C2', 'revenue')).toHaveClass('is-error');
      expect(cell('C2', 'revenue').querySelector('svg[aria-hidden]')).not.toBeNull();
      fireEvent.click(within(alert).getByRole('button', { name: 'Go to cell' }));
      await waitFor(() => expect(cell('C2', 'revenue')).toHaveFocus());
      expect(await axe(container)).toHaveNoViolations(); // has no axe violations with an error listed
      await editCell('C2', 'revenue', '10.0000'); // reverting the errored cell drops its error too
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(cell('C2', 'revenue')).not.toHaveClass('is-error');
    });

    it('conflict offers Reload row', async () => {
      serve({
        updateMembers: () => ({ ok: true, value: [{ code: 'C1', ok: false, errors: [{ field: null, code: 'conflict', message: 'Someone else changed this member' }] }] }),
        getMember: () => memberFixture('C1', { version: 3 }, { segment: 'MID' }),
      });
      renderList();
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      fireEvent.click(screen.getByRole('button', { name: 'Save all' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('C1 · Row: Someone else changed this member');
      fireEvent.click(screen.getByRole('button', { name: 'Reload row' }));
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('getMember', { modelCode: 'crm', entityCode: 'Customer', code: 'C1' }));
      await waitFor(() => expect(screen.queryByText(/rows? changed/)).toBeNull());
      expect(screen.queryByRole('alert')).toBeNull();
      await waitFor(() => expect(cell('C1', 'segment')).toHaveTextContent('MID'));
    });

    it('detail save then grid save conflicts instead of overwriting', async () => {
      serve({ updateMembers: () => ({ ok: true, value: [] }) });
      const props = { catalog: catalogFixture(), modelCode: 'crm', entityCode: 'Customer' };
      const { rerender } = render(<MemberList {...props} />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      rerender(<MemberList {...props} updated={memberFixture('C1', { version: 2 })} />);
      fireEvent.click(screen.getByRole('button', { name: 'Save all' }));
      await waitFor(() => expect(updateCalls()).toHaveLength(1));
      expect(updateCalls()[0][1]).toMatchObject({ rows: [{ code: 'C1', expectedVersion: 1 }] });
    });

    it('paste fills a block and skips read-only cells', async () => {
      const catalog = catalogFixture();
      catalog.models[0].entities[1].attributes.find((a) => a.code === 'segment')!.displayOrder = 0; // code, name, status, segment, region, …
      serve({ updateMembers: () => ({ ok: true, value: [] }) },
        page([memberFixture('C1', { masked: ['region'] }, { segment: 'MID', region: undefined as never }), memberFixture('C2')]));
      render(<MemberList catalog={catalog} modelCode="crm" entityCode="Customer" />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      fireEvent.touchStart(cell('C1', 'name')); // jsdom has touch events, so AG Grid focuses cells on touchstart, not mousedown
      fireEvent.paste(cell('C1', 'name'), { clipboardData: { getData: () => 'N1\tX\tSMB\tR1\r\nN2\tY\tENT\r\nN3\tZ\tSMB' } });
      expect(await screen.findByText('2 rows changed')).toBeVisible();
      expect(screen.getByText(/1 line skipped: not loaded/)).toBeVisible();
      expect(cell('C1', 'status')).toHaveTextContent('Active');
      fireEvent.click(screen.getByRole('button', { name: 'Save all' }));
      await waitFor(() => expect(updateCalls()).toHaveLength(1));
      expect(updateCalls()[0][1]).toEqual({ modelCode: 'crm', entityCode: 'Customer', channel: 'grid', rows: [
        { code: 'C1', expectedVersion: 1, name: 'N1', values: { segment: 'SMB' } }, // masked region not written
        { code: 'C2', expectedVersion: 1, name: 'N2', values: { segment: 'ENT' } },
      ] });
    });

    it('retired rows are not editable', async () => {
      const onOpen = vi.fn();
      serve({}, page([memberFixture('C1'), memberFixture('C3', { status: 'retired' })]));
      render(<MemberList catalog={catalogFixture()} modelCode="crm" entityCode="Customer" onOpen={onOpen} />);
      await screen.findByText('C3', {}, { timeout: 5000 });
      fireEvent.doubleClick(cell('C3', 'segment'), { detail: 2 });
      expect(cell('C3', 'segment').querySelector('input')).toBeNull();
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith('C3')); // non-editable cells still open the member
    });

    describe('on an approval entity', () => {
      const approvalCatalog = (canSubmit = true) => {
        const c = catalogFixture();
        Object.assign(c.models[0].entities[1], { editMode: 'approval', canSubmit, canWrite: false });
        return c;
      };
      const submitCalls = () => mdmMock.mock.calls.filter((c) => c[0] === 'submitChangeRequests');
      /** Double-click on a cell that cannot be edited opens the member instead. */
      async function expectReadOnly(onOpen: ReturnType<typeof vi.fn>, code: string, col: string) {
        onOpen.mockClear();
        fireEvent.doubleClick(cell(code, col), { detail: 2 });
        await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
        expect(cell(code, col).querySelector('input')).toBeNull();
      }

      it('submits edits for approval, then marks the rows pending and read-only', async () => {
        const onOpen = vi.fn();
        serve({ submitChangeRequests: () => ({ ok: true, value: [{ code: 'C1', ok: true, request: requestFixture('r5', { code: 'C1' }) }] }) });
        render(<MemberList catalog={approvalCatalog()} modelCode="crm" entityCode="Customer" onOpen={onOpen} />);
        await screen.findByText('C1', {}, { timeout: 5000 });
        await editCell('C1', 'segment', 'ENT');
        expect(screen.queryByRole('button', { name: 'Save all' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Submit 1 for approval' }));
        await waitFor(() => expect(submitCalls()).toHaveLength(1));
        expect(submitCalls()[0][1]).toEqual({ modelCode: 'crm', entityCode: 'Customer', channel: 'grid', rows: [{ code: 'C1', expectedVersion: 1, values: { segment: 'ENT' } }] });
        expect(updateCalls()).toHaveLength(0);
        await waitFor(() => expect(screen.queryByText('1 row changed')).toBeNull());
        await waitFor(() => expect(cell('C1', 'code')).toHaveTextContent('pending'));
        await expectReadOnly(onOpen, 'C1', 'segment');
      });

      it('drops grid edits of a row submitted from the detail', async () => {
        const props = { catalog: approvalCatalog(), modelCode: 'crm', entityCode: 'Customer' };
        const { rerender } = render(<MemberList {...props} />);
        await screen.findByText('C1', {}, { timeout: 5000 });
        await editCell('C1', 'segment', 'ENT');
        expect(screen.getByText('1 row changed')).toBeVisible();
        rerender(<MemberList {...props} updated={memberFixture('C1', { pending: { requestId: 'r5', mine: true } })} />);
        await waitFor(() => expect(screen.queryByText('1 row changed')).toBeNull());
        await waitFor(() => expect(cell('C1', 'code')).toHaveTextContent('pending'));
      });

      it('keeps rows with an open request read-only, and is read-only without submit rights', async () => {
        const onOpen = vi.fn();
        serve({}, page([memberFixture('C1', { pending: { requestId: null, mine: false } }), memberFixture('C2')]));
        const { unmount } = render(<MemberList catalog={approvalCatalog()} modelCode="crm" entityCode="Customer" onOpen={onOpen} />);
        await screen.findByText('C1', {}, { timeout: 5000 });
        expect(cell('C1', 'code')).toHaveTextContent('pending');
        expect(cell('C2', 'code')).not.toHaveTextContent('pending');
        await expectReadOnly(onOpen, 'C1', 'segment');
        unmount();
        render(<MemberList catalog={approvalCatalog(false)} modelCode="crm" entityCode="Customer" onOpen={onOpen} />);
        await screen.findByText('C2');
        await expectReadOnly(onOpen, 'C2', 'segment');
      });
    });

    it('switching entity drops the edits', async () => {
      const props = { catalog: catalogFixture(), modelCode: 'crm' };
      const { rerender } = render(<MemberList {...props} entityCode="Customer" />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      expect(screen.getByText('1 row changed')).toBeVisible();
      rerender(<MemberList {...props} entityCode="Region" />);
      await waitFor(() => expect(screen.queryByText(/rows? changed/)).toBeNull());
      expect(screen.queryByRole('button', { name: 'Save all' })).toBeNull();
      rerender(<MemberList {...props} entityCode="Customer" />);
      await screen.findByText('C1');
      expect(screen.queryByText(/rows? changed/)).toBeNull();
    });

    it('a save still running when its edits are dropped does not write into the new page', async () => {
      let answer!: (v: unknown) => void;
      serve({ updateMembers: () => new Promise((r) => { answer = r; }) });
      const props = { catalog: catalogFixture(), modelCode: 'crm', entityCode: 'Customer' };
      const { rerender } = render(<MemberList {...props} discardToken={0} />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      fireEvent.click(screen.getByRole('button', { name: 'Save all' }));
      await waitFor(() => expect(updateCalls()).toHaveLength(1));
      rerender(<MemberList {...props} discardToken={1} />);
      await waitFor(() => expect(screen.queryByText(/rows? changed/)).toBeNull());
      await act(async () => answer({ ok: true, value: [
        { code: 'C1', ok: true, member: memberFixture('C1', { version: 2 }, { segment: 'ENT' }) },
        { code: 'C2', ok: false, errors: [{ field: 'revenue', code: 'type', message: 'Expected a number' }] },
      ] }));
      expect(cell('C1', 'segment')).toHaveTextContent('SMB');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a new discardToken drops the edits', async () => {
      const props = { catalog: catalogFixture(), modelCode: 'crm', entityCode: 'Customer' };
      const { rerender } = render(<MemberList {...props} discardToken={0} />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      expect(screen.getByText('1 row changed')).toBeVisible();
      rerender(<MemberList {...props} discardToken={1} />);
      await waitFor(() => expect(screen.queryByText(/rows? changed/)).toBeNull());
    });

    it('an inline onChangedCount is not re-fired on every render', async () => {
      const calls: number[] = [];
      const props = { catalog: catalogFixture(), modelCode: 'crm', entityCode: 'Customer' };
      const { rerender } = render(<MemberList {...props} onChangedCount={(n) => calls.push(n)} />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      const before = calls.length;
      rerender(<MemberList {...props} onChangedCount={(n) => calls.push(n)} />);
      expect(calls.slice(before)).toEqual([]);
      expect(calls.at(-1)).toBe(1);
    });

    it('a failed Reload row says so', async () => {
      serve({
        updateMembers: () => ({ ok: true, value: [{ code: 'C1', ok: false, errors: [{ field: null, code: 'conflict', message: 'Someone else changed this member' }] }] }),
        getMember: () => { throw new Error('offline'); },
      });
      renderList();
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'segment', 'ENT');
      fireEvent.click(screen.getByRole('button', { name: 'Save all' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Reload row' }));
      expect(await screen.findByText('Row could not be reloaded: offline')).toBeVisible();
    });

    it('query controls are disabled while edits exist', async () => {
      const onChangedCount = vi.fn();
      render(<MemberList catalog={catalogFixture()} modelCode="crm" entityCode="Customer" onChangedCount={onChangedCount} />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      await editCell('C1', 'name', 'Acme');
      const box = screen.getByRole('searchbox', { name: /search/i });
      expect(box).toBeDisabled();
      expect(box).toHaveAttribute('placeholder', 'Save or discard changes first');
      expect(screen.getByRole('combobox', { name: 'Status filter' })).toBeDisabled();
      expect(onChangedCount).toHaveBeenLastCalledWith(1);
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(box).toBeEnabled());
      expect(onChangedCount).toHaveBeenLastCalledWith(0);
    });
  });

  describe('on a locked model', () => {
    const cell = (code: string, col: string) => document.querySelector(`.ag-row[row-id="id-${code}"] [col-id="${col}"]`) as HTMLElement;

    it('a non-administrator cannot edit cells, import or add members', async () => {
      render(<MemberList catalog={lockedCatalogFixture(false)} modelCode="crm" entityCode="Customer" />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      fireEvent.doubleClick(cell('C1', 'segment'), { detail: 2 });
      expect(cell('C1', 'segment').querySelector('input')).toBeNull();
      expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
      expect(screen.queryByRole('link', { name: 'New member' })).toBeNull();
    });

    it('a model administrator keeps editing', async () => {
      render(<MemberList catalog={lockedCatalogFixture(true)} modelCode="crm" entityCode="Customer" />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      fireEvent.doubleClick(cell('C1', 'segment'), { detail: 2 });
      await waitFor(() => expect(cell('C1', 'segment').querySelector('input')).not.toBeNull());
      expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
      expect(screen.getByRole('link', { name: 'New member' })).toBeVisible();
    });

    it('edits made before the lock arrived cannot be saved, only discarded', async () => {
      const { rerender } = render(<MemberList catalog={catalogFixture()} modelCode="crm" entityCode="Customer" />);
      await screen.findByText('C1', {}, { timeout: 5000 });
      fireEvent.doubleClick(cell('C1', 'segment'), { detail: 2 });
      const input = await waitFor(() => { const i = cell('C1', 'segment').querySelector('input'); expect(i).not.toBeNull(); return i!; });
      fireEvent.input(input, { target: { value: 'ENT' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(await screen.findByRole('button', { name: 'Save all' })).toBeEnabled();
      rerender(<MemberList catalog={lockedCatalogFixture(false)} modelCode="crm" entityCode="Customer" />);
      expect(screen.getByRole('button', { name: 'Save all' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Discard' })).toBeEnabled();
    });
  });
});
