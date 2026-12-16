import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { catalogFixture, memberFixture } from '../fixtures';
import { ExportButton } from './ExportButton';
import { memberSource } from './export';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const entity = catalogFixture().models[0].entities.find((e) => e.code === 'Customer')!;
const query = { modelCode: 'crm', entityCode: 'Customer', filters: [], orderBy: [] };
const renderButton = () => render(<ExportButton source={memberSource(entity, query)} />);
const choose = (name: string) => { fireEvent.click(screen.getByRole('button', { name: 'Export' })); fireEvent.click(screen.getByRole('button', { name, hidden: true })); };

describe('ExportButton', () => {
  beforeEach(() => {
    mdmMock.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  it('follows the cursor, then downloads once', async () => {
    mdmMock.mockResolvedValueOnce({ rows: [memberFixture('C1')], nextCursor: 'p2' }).mockResolvedValueOnce({ rows: [memberFixture('C2')], nextCursor: null });
    const { container } = renderButton();
    expect(await axe(container)).toHaveNoViolations();
    choose('CSV');
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(1));
    expect(mdmMock).toHaveBeenCalledTimes(2);
    expect(mdmMock.mock.calls[0][1]).toMatchObject({ pageSize: 500 });
    expect(mdmMock.mock.calls[1][1]).toMatchObject({ pageSize: 500, after: 'p2' });
  });

  it('cancel stops after the current page', async () => {
    let release!: (v: never) => void;
    mdmMock.mockReturnValueOnce(new Promise((r) => { release = r; }));
    const { container } = renderButton();
    choose('CSV');
    expect(await screen.findByText('Exporting 0 members…')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    release({ rows: [memberFixture('C1')], nextCursor: 'p2' } as never);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export' })).toBeVisible());
    expect(mdmMock).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('does not download after unmount', async () => {
    let release!: (v: never) => void;
    mdmMock.mockReturnValueOnce(new Promise((r) => { release = r; }));
    const { unmount } = renderButton();
    choose('CSV');
    await screen.findByText('Exporting 0 members…');
    unmount();
    release({ rows: [memberFixture('C1')], nextCursor: 'p2' } as never);
    await new Promise((r) => setTimeout(r, 20));
    expect(mdmMock).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('shows errors in an alert', async () => {
    mdmMock.mockRejectedValueOnce(new Error('offline'));
    renderButton();
    choose('Excel');
    expect(await screen.findByRole('alert')).toHaveTextContent('offline');
  });
});
