import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SecurityLogEntry } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { ChangeLogTab } from './ChangeLogTab';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

const entry = (id: number, x: Partial<SecurityLogEntry> = {}): SecurityLogEntry => ({
  id, at: '2026-03-01T10:00:00.000Z', byEmail: 'admin@example.com', action: 'grant', modelCode: 'crm', entityCode: 'Customer',
  before: null, after: { userEmail: 'ann@example.com', role: 'steward' }, ...x,
});

describe('ChangeLogTab', () => {
  beforeEach(() => mdmMock.mockReset());

  it('lists changes and loads the next page', async () => {
    mdmMock.mockResolvedValueOnce({ entries: [entry(9)], next: 9 } as never)
      .mockResolvedValueOnce({ entries: [entry(8, { action: 'owners', entityCode: null, after: ['x@example.com'] })], next: null } as never);
    const { container } = render(<ChangeLogTab modelCode="crm" />);
    expect(await screen.findByText(/Steward for ann@example\.com/)).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('getSecurityLog', { modelCode: 'crm' });
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Owners')).toBeVisible();
    expect(mdmMock).toHaveBeenLastCalledWith('getSecurityLog', { modelCode: 'crm', after: 9 });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull());
  });

  it('says so when nothing has changed', async () => {
    mdmMock.mockResolvedValue({ entries: [], next: null } as never);
    render(<ChangeLogTab modelCode={null} />);
    expect(await screen.findByText('No security changes yet')).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('getSecurityLog', { modelCode: null });
  });
});
