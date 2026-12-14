import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { NotificationsToggle } from './NotificationsToggle';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const setting = (enabled: boolean) => ({ ok: true as const, value: { modelCode: 'crm', enabled, changedBy: null, changedAt: null } });

describe('NotificationsToggle', () => {
  beforeEach(() => mdmMock.mockReset());

  it('shows the model setting and switches it', async () => {
    mdmMock.mockResolvedValueOnce(setting(false)).mockResolvedValueOnce(setting(true));
    const { container } = render(<NotificationsToggle modelCode="crm" />);
    const box = await screen.findByRole('checkbox', { name: /Notify approvers and requesters/ });
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).not.toBeChecked();
    expect(mdmMock).toHaveBeenCalledWith('getNotifications', { modelCode: 'crm' });
    fireEvent.click(box);
    expect(mdmMock).toHaveBeenLastCalledWith('setNotifications', { modelCode: 'crm', enabled: true });
    await waitFor(() => expect(box).toBeChecked());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows a refusal and keeps the old state', async () => {
    mdmMock.mockResolvedValueOnce(setting(true)).mockResolvedValueOnce({ ok: false, errors: [{ field: null, code: 'invalid', message: 'No such model' }] });
    render(<NotificationsToggle modelCode="crm" />);
    const box = await screen.findByRole('checkbox', { name: /Notify approvers and requesters/ });
    await waitFor(() => expect(box).toBeChecked());
    fireEvent.click(box);
    expect(await screen.findByText('No such model')).toBeVisible();
    expect(box).toBeChecked();
  });
});
