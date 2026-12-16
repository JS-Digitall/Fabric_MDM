import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityDto, ReleaseDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { ReleasePanel } from './ReleasePanel';
import { catalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

const customer = (x: Partial<EntityDto> = {}): EntityDto => ({ ...catalogFixture().models[0].entities.find((e) => e.code === 'Customer')!, ...x });
const release = (x: Partial<ReleaseDto> = {}): ReleaseDto => ({
  number: 1, publishedBy: 'admin@example.com', publishedAt: '2026-12-09T10:00:00.000Z', memberCount: 2, note: 'Q4', table: 'pub.crm_Customer', modelVersion: null, ...x,
});
const serve = (releases: ReleaseDto[], published?: Awaited<ReturnType<typeof mdm<'publishEntity'>>>) =>
  mdmMock.mockImplementation((async (name: string) => {
    if (name === 'listReleases') return releases;
    if (name === 'publishEntity') { if (published?.ok) releases.unshift(published.value); return published; }
    throw new Error(`unexpected ${name}`);
  }) as never);

describe('ReleasePanel', () => {
  beforeEach(() => { mdmMock.mockReset(); });

  it('an administrator publishes a release with a note', async () => {
    serve([], { ok: true, value: release() });
    const { container } = render(<ReleasePanel modelCode="crm" entity={customer({ canAdmin: true })} />);
    expect(await screen.findByText('Not published yet.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: ' Q4 ' } });
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Publish release' }));
    expect(mdmMock).toHaveBeenCalledWith('publishEntity', { modelCode: 'crm', entityCode: 'Customer', note: 'Q4' });
    expect(await screen.findByText('Release 1 published · 2 members')).toBeVisible();
    await waitFor(() => expect(screen.getByRole('cell', { name: 'Q4' })).toBeVisible());
    expect(screen.queryByLabelText('Note')).toBeNull();
  });

  it('others see the release list but no Publish button', async () => {
    serve([release({ number: 2, note: null, memberCount: 3 }), release()]);
    const { container } = render(<ReleasePanel modelCode="crm" entity={customer({ canAdmin: false })} />);
    expect(await screen.findByRole('row', { name: /^2 .* 3\s*$/ })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'Q4' })).toBeVisible();
    expect(screen.getByText('pub.crm_Customer', { exact: false })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows refused publishes', async () => {
    serve([], { ok: false, errors: [{ field: 'note', code: 'invalid', message: 'Note is at most 500 characters' }] });
    render(<ReleasePanel modelCode="crm" entity={customer({ canAdmin: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish release' }));
    expect(await screen.findByLabelText('Note')).toHaveAccessibleDescription(expect.stringContaining('Note is at most 500 characters'));
  });

  it('shows thrown errors', async () => {
    mdmMock.mockImplementation((async (name: string) => {
      if (name === 'listReleases') return [];
      throw new Error('Forbidden: not an administrator');
    }) as never);
    render(<ReleasePanel modelCode="crm" entity={customer({ canAdmin: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish release' }));
    expect(await screen.findByText('Forbidden: not an administrator')).toBeVisible();
  });
});
