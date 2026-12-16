import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelVersionDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { formatDateTime } from '@/ui';
import { ModelLock } from './ModelLock';
import { catalogFixture, lockedCatalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
// jsdom has no showModal/close.
HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });

const version = (number: number, label: string | null = null): ModelVersionDto => ({
  number, label, committedBy: 'boss@example.com', committedAt: '2026-11-30T18:00:00.000Z', releases: [{ kind: 'entity', code: 'Customer', releaseNumber: number }],
});
type Calls = Record<string, (input: never) => unknown>;
const serve = (calls: Calls) => mdmMock.mockImplementation((async (name: string, input: never) => {
  if (calls[name]) return calls[name](input);
  throw new Error(`unexpected ${name}`);
}) as never);
const setup = (model = catalogFixture().models[0]) => {
  const onChanged = vi.fn();
  return { ...render(<ModelLock model={model} onChanged={onChanged} />), onChanged };
};

describe('ModelLock', () => {
  beforeEach(() => { mdmMock.mockReset(); });

  it('lists versions with number, label, who and when', async () => {
    serve({ listModelVersions: () => [version(2, 'November close'), version(1)] });
    const { container } = setup();
    const table = await screen.findByRole('table', { name: 'Model versions' });
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent(`2November closeboss@example.com${formatDateTime('2026-11-30T18:00:00.000Z')}`);
    expect(rows).toHaveLength(3);
    expect(mdmMock).toHaveBeenCalledWith('listModelVersions', { modelCode: 'crm' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('an administrator locks an open model with an optional note', async () => {
    const lock = vi.fn(() => ({ ok: true, value: { by: 'admin@example.com', at: '2026-12-16T10:00:00.000Z', note: 'Close' } }));
    serve({ listModelVersions: () => [], lockModel: lock });
    const { onChanged } = setup();
    expect(await screen.findByText('No versions committed yet.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Commit' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Lock note'), { target: { value: ' Close ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(lock).toHaveBeenCalledWith({ modelCode: 'crm', note: 'Close' });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('an administrator unlocks a locked model', async () => {
    const unlock = vi.fn(() => ({ ok: true, value: null }));
    serve({ listModelVersions: () => [], unlockModel: unlock });
    const { onChanged } = setup(lockedCatalogFixture(true).models[0]);
    expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Unlock' }));
    expect(unlock).toHaveBeenCalledWith({ modelCode: 'crm' });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('commit lists every refusal, then closes and refreshes on success', async () => {
    let versions = [version(1)];
    const commit = vi.fn()
      .mockReturnValueOnce({ ok: false, errors: [
        { field: 'Customer', code: 'invalid', message: 'Customer: 12 members with warnings' },
        { field: 'Region', code: 'invalid', message: 'Region: rules changed since the last validate all' },
      ] })
      .mockImplementationOnce(() => { versions = [version(2, 'Q4'), ...versions]; return { ok: true, value: versions[0] }; });
    serve({ listModelVersions: () => versions, commitModel: commit });
    const { onChanged, container } = setup(lockedCatalogFixture(true).models[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Commit' }));
    const dialog = screen.getByRole('dialog', { name: 'Commit CRM' });
    fireEvent.change(within(dialog).getByLabelText(/Label/), { target: { value: 'Q4' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Commit version' }));
    expect(commit).toHaveBeenLastCalledWith({ modelCode: 'crm', label: 'Q4' });
    const items = await within(dialog).findAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(['Customer: 12 members with warnings', 'Region: rules changed since the last validate all']);
    expect(await axe(container)).toHaveNoViolations();
    expect(onChanged).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Commit version' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('Q4')).toBeVisible();
  });

  it('a commit without a label sends none', async () => {
    const commit = vi.fn(() => ({ ok: true, value: version(1) }));
    serve({ listModelVersions: () => [], commitModel: commit });
    setup(lockedCatalogFixture(true).models[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Commit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Commit version' }));
    expect(commit).toHaveBeenCalledWith({ modelCode: 'crm' });
  });

  it('shows no buttons to a non-administrator', async () => {
    serve({ listModelVersions: () => [version(1)] });
    setup(lockedCatalogFixture(false).models[0]);
    expect(await screen.findByRole('table', { name: 'Model versions' })).toBeVisible();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    setup(catalogFixture(false).models[0]);
    await waitFor(() => expect(screen.getAllByRole('table', { name: 'Model versions' })).toHaveLength(2));
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
