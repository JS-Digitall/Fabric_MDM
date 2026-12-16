import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeRequestDetail } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { catalogFixture, lockedCatalogFixture, memberFixture, requestFixture } from '../fixtures';
import { RequestDetail } from './RequestDetail';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

// jsdom has no showModal/close.
HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });

const detail = (x: Partial<ChangeRequestDetail> = {}): ChangeRequestDetail => ({
  ...requestFixture('r1', { code: 'C-1042', revision: 4 }),
  current: memberFixture('C-1042', { name: 'Müller GmbH', masked: ['founded'] }, { revenue: '10000.0000' }),
  proposed: { name: 'Müller GmbH & Co. KG', status: 'active', values: { region: 'EMEA', revenue: '12500.0000', segment: 'SMB', founded: null }, masked: ['founded'] },
  changedFields: ['name', 'revenue', 'founded'],
  comments: [{ id: 'k1', author: 'ann@example.com', createdAt: '2026-01-02T03:04:05.000Z', body: 'New contract, see CRM case 4711.' }],
  attachments: [], canDecide: true, canEdit: false, ...x,
});

/** getChangeRequest answers from `details` in turn (the last one repeats); other calls get `result`. */
function serve(details: (ChangeRequestDetail | null)[], result: unknown = { ok: true, value: requestFixture('r1') }) {
  let n = 0;
  mdmMock.mockImplementation((async (name: string) => (name === 'getChangeRequest' ? details[Math.min(n++, details.length - 1)] : result)) as never);
}

const table = () => screen.getByRole('table', { name: 'Proposed changes' });

describe('RequestDetail', () => {
  beforeEach(() => { mdmMock.mockReset(); window.location.hash = ''; });

  it('shows only changed fields until "Show all fields", with masked changes hidden', async () => {
    serve([detail()]);
    const { container } = render(<RequestDetail catalog={catalogFixture()} id="r1" />);
    expect(await screen.findByRole('heading', { name: 'Customer C-1042' })).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('getChangeRequest', { id: 'r1' });
    const rows = within(table()).getAllByRole('row') as HTMLTableRowElement[];
    expect(rows.map((r) => r.cells[0].textContent)).toEqual(['Field', 'Name', 'Revenue', 'Founded']);
    expect(rows[0].cells[1]).toHaveTextContent('Current');
    expect(rows[1]).toHaveTextContent('Müller GmbH');
    expect(rows[1]).toHaveTextContent('Müller GmbH & Co. KG');
    expect(rows[1]).toHaveTextContent('changed');
    expect(rows[3].cells[1]).toHaveTextContent('(hidden)');
    expect(rows[3].cells[2]).toHaveTextContent('changed (hidden)');
    expect(screen.getByText('New contract, see CRM case 4711.')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show all fields' }));
    expect((within(table()).getAllByRole('row') as HTMLTableRowElement[]).map((r) => r.cells[0].textContent))
      .toEqual(['Field', 'Name', 'Status', 'region', 'Revenue', 'Segment', 'Founded']);
  });

  it('says which version a rollback request restores', async () => {
    serve([detail({ channel: 'rollback', restoredFrom: 2 })]);
    render(<RequestDetail catalog={catalogFixture()} id="r1" />);
    expect(await screen.findByText(/Rollback to version 2/)).toBeVisible();
  });

  it('names no rollback on an ordinary request', async () => {
    serve([detail()]);
    render(<RequestDetail catalog={catalogFixture()} id="r1" />);
    await screen.findByRole('heading', { name: 'Customer C-1042' });
    expect(screen.queryByText(/Rollback to version/)).toBeNull();
  });

  it('warns when the request is stale', async () => {
    serve([detail({ stale: true })]);
    render(<RequestDetail catalog={catalogFixture()} id="r1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The member changed since this request was made');
  });

  it('approves with the revision it showed and reloads', async () => {
    serve([detail(), detail({ state: 'approved', canDecide: false, decidedBy: 'boss@example.com' })]);
    const onDecided = vi.fn();
    render(<RequestDetail catalog={catalogFixture()} id="r1" onDecided={onDecided} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('decideChangeRequest', { id: 'r1', expectedRevision: 4, decision: 'approve' }));
    expect(onDecided).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Approved/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    // Decided: the live member may already include the change, so it is not "current" for the request.
    expect((within(table()).getAllByRole('row')[0] as HTMLTableRowElement).cells[1]).toHaveTextContent('Now');
  });

  it('reloads after a refused decision so a retry uses the new revision', async () => {
    const conflict = { ok: false, errors: [{ field: null, code: 'conflict', message: 'The member changed since this request was made' }] };
    serve([detail(), detail({ revision: 5, stale: true })], conflict);
    const onDecided = vi.fn();
    render(<RequestDetail catalog={catalogFixture()} id="r1" onDecided={onDecided} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(mdmMock.mock.calls.filter(([n]) => n === 'getChangeRequest')).toHaveLength(2));
    expect(await screen.findAllByText('The member changed since this request was made')).not.toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('decideChangeRequest', { id: 'r1', expectedRevision: 5, decision: 'approve' }));
    expect(onDecided).not.toHaveBeenCalled();
  });

  it('needs a reason to reject', async () => {
    serve([detail()]);
    render(<RequestDetail catalog={catalogFixture()} id="r1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = screen.getByRole('dialog', { name: 'Reject request' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(within(dialog).getByText('Give a reason for the rejection')).toBeVisible();
    expect(mdmMock).not.toHaveBeenCalledWith('decideChangeRequest', expect.anything());
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'No contract' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('decideChangeRequest', { id: 'r1', expectedRevision: 4, decision: 'reject', comment: 'No contract' }));
  });

  it('offers Edit and Withdraw, not Approve, to the requester', async () => {
    serve([detail({ canDecide: false, canEdit: true, kind: 'create', current: null })]);
    render(<RequestDetail catalog={catalogFixture()} id="r1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(window.location.hash).toBe('#/m/crm/e/Customer/new/r/r1');
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw request' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('withdrawChangeRequest', { id: 'r1', expectedRevision: 4 }));
  });

  it('posts a comment and shows it after the reload', async () => {
    const posted = { id: 'k2', author: 'boss@example.com', createdAt: '2026-01-03T00:00:00.000Z', body: 'Looks fine' };
    serve([detail(), detail({ comments: [...detail().comments, posted] })], { ok: true, value: posted });
    render(<RequestDetail catalog={catalogFixture()} id="r1" />);
    fireEvent.change(await screen.findByLabelText('Add a comment'), { target: { value: 'Looks fine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('addChangeRequestComment', { id: 'r1', body: 'Looks fine' }));
    expect(await screen.findByText('Looks fine')).toBeVisible();
    expect(screen.getByLabelText('Add a comment')).toHaveValue('');
  });

  it('says plainly when the request is missing or out of reach', async () => {
    serve([null]);
    render(<RequestDetail catalog={catalogFixture()} id="nope" />);
    expect(await screen.findByText("This request doesn't exist or you can't see it")).toBeVisible();
  });

  it('on a locked model a non-administrator cannot approve, but can still reject', async () => {
    serve([detail()]);
    render(<RequestDetail catalog={lockedCatalogFixture(false)} id="r1" />);
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
    expect(screen.getByText(/Locked by boss@example\.com since .+\. Approving waits until the model is unlocked\./)).toBeVisible();
  });

  it('on a locked model a model administrator can approve', async () => {
    serve([detail()]);
    render(<RequestDetail catalog={lockedCatalogFixture(true)} id="r1" />);
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.queryByText(/Locked by/)).toBeNull();
  });
});
