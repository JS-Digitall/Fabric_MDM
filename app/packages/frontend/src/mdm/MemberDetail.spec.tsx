import { fireEvent, render, screen, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberRow, Result } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { catalogFixture, memberFixture } from './fixtures';
import { MemberDetail } from './MemberDetail';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

function serve(member: MemberRow, save?: Result<MemberRow>) {
  mdmMock.mockImplementation((async (name: string) => {
    switch (name) {
      case 'getMember': return member;
      case 'getMemberHistory': return [
        { version: 2, status: 'active', values: {}, name: null, changedBy: 'b@example.com', changedAt: '2026-01-02T00:00:00Z', channel: 'ui' },
        { version: 1, status: 'draft', values: {}, name: null, changedBy: 'a@example.com', changedAt: '2026-01-01T00:00:00Z', channel: 'api' },
      ];
      case 'queryMembers': return { rows: [memberFixture('EMEA'), memberFixture('APAC')], nextCursor: null };
      default: return save;
    }
  }) as never);
}
const renderDetail = () => render(<MemberDetail catalog={catalogFixture()} modelCode="crm" entityCode="Customer" code="C1" />);

describe('MemberDetail', () => {
  beforeEach(() => mdmMock.mockReset());

  it('links a field error to its input', async () => {
    serve(memberFixture('C1', { status: 'draft' }), { ok: false, errors: [{ field: 'revenue', code: 'precision', message: 'At most 4 digits after the point' }] });
    const { container } = renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByLabelText('Revenue')).toHaveAccessibleDescription('At most 4 digits after the point');
    expect(mdmMock).toHaveBeenCalledWith('updateMember', expect.objectContaining({ code: 'C1', expectedVersion: 1, channel: 'ui' }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('explains a conflict and offers a reload', async () => {
    serve(memberFixture('C1'), { ok: false, errors: [{ field: null, code: 'conflict', message: 'Version mismatch' }] });
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Someone else changed this member. Reload to see their version.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled();
  });

  it('offers only legal status moves', async () => {
    serve(memberFixture('C1', { status: 'draft' }));
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Activate' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retire' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Block' })).toBeNull();
  });

  it('shows a retired member read-only', async () => {
    serve(memberFixture('C1', { status: 'retired' }));
    renderDetail();
    expect(await screen.findByLabelText('Revenue')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('lists history newest first', async () => {
    serve(memberFixture('C1', { version: 2 }));
    renderDetail();
    const history = await screen.findByRole('region', { name: /history/i });
    const items = await within(history).findAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining('Version 2'), expect.stringContaining('Version 1')]);
  });

  it('holds status moves while there are unsaved edits', async () => {
    serve(memberFixture('C1', { status: 'draft' }));
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Activate' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'Enterprise' } });
    expect(screen.getByRole('button', { name: 'Activate' })).toBeDisabled();
    expect(screen.getByText(/save or undo your changes/i)).toBeVisible();
  });

  it('sends an unticked Yes/No as false on create', async () => {
    const catalog = catalogFixture();
    catalog.models[0].entities[1].attributes.push({ code: 'vip', name: 'VIP', dataType: 'bool', mandatory: true, defaultValue: null,
      displayOrder: 5, displayWidth: null, description: null, reference: null, length: null, precision: null, scale: null });
    serve(memberFixture('X'), { ok: true, value: memberFixture('N1') });
    render(<MemberDetail catalog={catalog} modelCode="crm" entityCode="Customer" />);
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'N1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create member' }));
    expect(mdmMock).toHaveBeenCalledWith('createMember', expect.objectContaining({ values: expect.objectContaining({ vip: false }) }));
  });
});

