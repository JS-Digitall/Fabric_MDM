import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { catalogFixture, memberFixture } from './fixtures';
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

  it('offers "New member" only to writers', async () => {
    const { unmount } = renderList();
    expect(await screen.findByRole('link', { name: /new member/i })).toHaveAttribute('href', '#/m/crm/e/Customer/new');
    unmount();
    render(<MemberList catalog={catalogFixture(false)} modelCode="crm" entityCode="Customer" />);
    await screen.findByText('C1');
    expect(screen.queryByRole('link', { name: /new member/i })).toBeNull();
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
});
