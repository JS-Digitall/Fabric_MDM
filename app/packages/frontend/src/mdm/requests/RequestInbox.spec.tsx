import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { catalogFixture, lockedCatalogFixture, requestFixture } from '../fixtures';
import { RequestInbox } from './RequestInbox';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

// jsdom has no showModal/close.
HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });

const rows = [
  requestFixture('1', { batchId: 'b1', stale: true }),
  requestFixture('2', { batchId: 'b1', revision: 3 }),
  requestFixture('3', { kind: 'create', requestedBy: 'bob@example.com' }),
];

function serve(decide: unknown = { ok: true, value: [] }) {
  mdmMock.mockImplementation((async (name: string) => (name === 'listChangeRequests' ? { rows, nextCursor: null, total: 3 } : decide)) as never);
}

describe('RequestInbox', () => {
  beforeEach(() => mdmMock.mockReset());

  it('lists the requests waiting for me, with a stale marker and the batch shortcut', async () => {
    serve();
    const { container } = render(<RequestInbox catalog={catalogFixture()} tab="toDecide" />);
    expect(await screen.findByRole('link', { name: 'C-1' })).toHaveAttribute('href', '#/requests/r/1');
    expect(mdmMock).toHaveBeenCalledWith('listChangeRequests', { view: 'toDecide' });
    expect(screen.getByText('3 requests')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Waiting for me' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getAllByText('Stale')).toHaveLength(1);
    expect(screen.getByText('bob@example.com')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '2 from one save · select all' }));
    expect(screen.getByRole('checkbox', { name: 'Select C-1' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select C-2' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select C-3' })).not.toBeChecked();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('approves the selected rows with their revisions and lists per-item failures', async () => {
    serve({ ok: true, value: [
      { id: '1', ok: true, request: requestFixture('1', { state: 'approved' }) },
      { id: '3', ok: false, errors: [{ field: null, code: 'conflict', message: 'The member changed since this request was made' }] },
    ] });
    render(<RequestInbox catalog={catalogFixture()} tab="toDecide" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select C-1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select C-3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve selected' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('decideChangeRequests', {
      items: [{ id: '1', expectedRevision: 1 }, { id: '3', expectedRevision: 1 }], decision: 'approve',
    }));
    expect(await screen.findByText(/C-3: The member changed since this request was made/)).toBeVisible();
  });

  it('asks for a reason before rejecting the selected rows', async () => {
    serve();
    render(<RequestInbox catalog={catalogFixture()} tab="toDecide" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select C-2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject selected' }));
    const dialog = screen.getByRole('dialog', { name: 'Reject 1 request' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(within(dialog).getByText('Give a reason for the rejection')).toBeVisible();
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(mdmMock).not.toHaveBeenCalledWith('decideChangeRequests', expect.anything());
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Wrong region' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('decideChangeRequests', {
      items: [{ id: '2', expectedRevision: 3 }], decision: 'reject', comment: 'Wrong region',
    }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows my requests without checkboxes and filters by state', async () => {
    serve();
    const { container } = render(<RequestInbox catalog={catalogFixture()} tab="mine" />);
    await screen.findByRole('link', { name: 'C-1' });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve selected' })).toBeNull();
    fireEvent.change(screen.getByLabelText('State'), { target: { value: 'rejected' } });
    fireEvent.change(screen.getByLabelText('Entity'), { target: { value: 'crm/Customer' } });
    await waitFor(() => expect(mdmMock).toHaveBeenLastCalledWith('listChangeRequests',
      { view: 'mine', state: 'rejected', modelCode: 'crm', entityCode: 'Customer' }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('drops a Load more answer that arrives after the filter changed', async () => {
    let answerMore!: (v: unknown) => void;
    mdmMock.mockImplementation(((_: string, input?: { after?: string; state?: string }) => {
      if (input?.after) return new Promise((res) => { answerMore = res; });
      return Promise.resolve(input?.state ? { rows: [rows[2]], nextCursor: null, total: 1 } : { rows: [rows[0]], nextCursor: 'c1', total: 2 });
    }) as never);
    render(<RequestInbox catalog={catalogFixture()} tab="mine" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    fireEvent.change(screen.getByLabelText('State'), { target: { value: 'rejected' } });
    expect(await screen.findByRole('link', { name: 'C-3' })).toBeVisible();
    answerMore({ rows: [rows[1]], nextCursor: null, total: 2 });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('link', { name: 'C-2' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'C-1' })).toBeNull();
  });

  it('keeps the reject dialog title while the list reloads, and tells the shell', async () => {
    serve();
    const onDecided = vi.fn();
    render(<RequestInbox catalog={catalogFixture()} tab="toDecide" onDecided={onDecided} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select C-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject selected' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select C-1', hidden: true }));
    expect(screen.getByRole('dialog', { name: 'Reject 1 request' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select C-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve selected' }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
  });

  it('loads the next page from the cursor', async () => {
    mdmMock.mockResolvedValueOnce({ rows: [rows[0]], nextCursor: 'c1', total: 2 } as never)
      .mockResolvedValueOnce({ rows: [rows[2]], nextCursor: null, total: 2 } as never);
    render(<RequestInbox catalog={catalogFixture()} tab="mine" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('link', { name: 'C-3' })).toBeVisible();
    expect(mdmMock).toHaveBeenLastCalledWith('listChangeRequests', { view: 'mine', after: 'c1' });
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('on a locked model a non-administrator cannot approve the selection, but can reject it', async () => {
    serve();
    render(<RequestInbox catalog={lockedCatalogFixture(false)} tab="toDecide" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select C-1' }));
    expect(screen.getByRole('button', { name: 'Approve selected' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject selected' })).toBeEnabled();
    expect(screen.getByText(/CRM: Locked by boss@example\.com since .+\. Approving waits until the model is unlocked\./)).toBeVisible();
  });

  it('on a locked model a model administrator can approve the selection', async () => {
    serve();
    render(<RequestInbox catalog={lockedCatalogFixture(true)} tab="toDecide" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select C-1' }));
    expect(screen.getByRole('button', { name: 'Approve selected' })).toBeEnabled();
  });
});
