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

  it('keeps loaded entries when the next page fails', async () => {
    mdmMock.mockResolvedValueOnce({ entries: [entry(9)], next: 9 } as never).mockRejectedValueOnce(new Error('Network down'));
    render(<ChangeLogTab modelCode="crm" />);
    expect(await screen.findByText(/Steward for ann@example\.com/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Network down')).toBeVisible();
    expect(screen.getByText(/Steward for ann@example\.com/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeVisible();
  });

  it('says so when nothing has changed', async () => {
    mdmMock.mockResolvedValue({ entries: [], next: null } as never);
    render(<ChangeLogTab modelCode={null} />);
    expect(await screen.findByText('No security changes yet')).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('getSecurityLog', { modelCode: null });
  });

  it('describes entity settings changes in words', async () => {
    mdmMock.mockResolvedValue({ entries: [
      entry(2, { action: 'entity', before: { editMode: 'direct' }, after: { editMode: 'approval' } }),
      entry(1, { action: 'entity', before: { scopeAttrs: [null, null, null] }, after: { scopeAttrs: ['region', null, null] } }),
    ], next: null } as never);
    render(<ChangeLogTab modelCode="crm" />);
    expect(await screen.findByText('Edit mode: direct → approval')).toBeVisible();
    expect(screen.getByText('Row scope: none → region')).toBeVisible();
    expect(screen.getAllByText('Entity settings')).toHaveLength(2);
  });

  it('keeps row scope positions when a slot moves', async () => {
    mdmMock.mockResolvedValue({ entries: [
      entry(1, { action: 'entity', before: { scopeAttrs: ['region', null, null] }, after: { scopeAttrs: [null, 'region', null] } }),
    ], next: null } as never);
    render(<ChangeLogTab modelCode="crm" />);
    expect(await screen.findByText('Row scope: region → –, region')).toBeVisible();
  });

  it('describes lock, unlock and commit in words', async () => {
    const lock = { by: 'boss@example.com', at: '2026-12-16T09:00:00.000Z', note: 'Month-end close' };
    mdmMock.mockResolvedValue({ entries: [
      entry(3, { action: 'commit', entityCode: null, before: lock, after: { number: 4, label: 'November', committedBy: 'boss@example.com', committedAt: '2026-12-16T10:00:00.000Z',
        releases: [{ kind: 'entity', code: 'Customer', releaseNumber: 7 }, { kind: 'hierarchy', code: 'Tree', releaseNumber: 2 }] } }),
      entry(2, { action: 'unlock', entityCode: null, before: lock, after: null }),
      entry(1, { action: 'lock', entityCode: null, before: null, after: lock }),
      entry(0, { action: 'lock', entityCode: null, before: null, after: { ...lock, note: null } }),
    ], next: null } as never);
    render(<ChangeLogTab modelCode="crm" />);
    expect(await screen.findByText('Version 4 “November”, 2 releases')).toBeVisible();
    expect(screen.getByText('Unlocked')).toBeVisible();
    expect(screen.getAllByText('Note: Month-end close')).toHaveLength(2); // the unlock shows the lock it ended
    expect(screen.getByText('No note')).toBeVisible();
  });
});
