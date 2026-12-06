import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
});
