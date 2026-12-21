import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeRequestDetail, HistoryEntry, MemberRow, MemberValue, Result } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { catalogFixture, lockedCatalogFixture, memberFixture, requestFixture } from './fixtures';
import { MemberDetail } from './MemberDetail';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

function serve(member: MemberRow, save?: Result<MemberRow>) {
  mdmMock.mockImplementation((async (name: string) => {
    switch (name) {
      case 'getMember': return member;
      case 'getMemberHistory': return [
        { version: 2, status: 'draft', values: { segment: 'Mid' }, masked: [], name: null, changedBy: 'b@example.com', changedAt: '2026-01-02T00:00:00Z', channel: 'ui', changeRequestId: null, approvedBy: null, restoredFrom: null },
        { version: 1, status: 'draft', values: { segment: 'SMB' }, masked: [], name: null, changedBy: 'a@example.com', changedAt: '2026-01-01T00:00:00Z', channel: 'api', changeRequestId: null, approvedBy: null, restoredFrom: null },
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
    await waitFor(() => expect(screen.getByLabelText('Revenue')).toHaveFocus()); // focus goes to what needs fixing
    expect(mdmMock).toHaveBeenCalledWith('updateMember', expect.objectContaining({ code: 'C1', expectedVersion: 1, channel: 'ui' }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('a reference with more than 500 choices searches as you type', async () => {
    serve(memberFixture('C1', { status: 'draft' }));
    const base = mdmMock.getMockImplementation()!;
    mdmMock.mockImplementation((async (name: string, input: { search?: string }) => (name === 'queryMembers'
      ? { rows: input.search ? [memberFixture('APAC')] : [memberFixture('EMEA')], nextCursor: input.search ? null : 'more' }
      : base(name as never, input as never))) as never);
    renderDetail();
    const box = await screen.findByRole('combobox', { name: /region/i });
    fireEvent.change(box, { target: { value: 'AP' } });
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('queryMembers', expect.objectContaining({ entityCode: 'Region', search: 'AP', pageSize: 20 })));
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
    const revenue = await screen.findByLabelText('Revenue');
    expect(revenue).toHaveAttribute('readonly'); // focusable and copyable, not disabled
    expect(revenue).not.toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: /retire|activate/i })).toBeNull();
    expect(screen.getByRole('list', { name: 'Lifecycle' }).querySelector('[aria-current="step"]')).toHaveTextContent('Retired');
  });

  it('lists revisions newest first with what each changed', async () => {
    serve(memberFixture('C1', { version: 2 }));
    renderDetail();
    const revisions = await screen.findByRole('region', { name: 'Revisions' });
    const rows = within(revisions).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[0].textContent)).toEqual(['2', '1']);
    expect(within(rows[0]).getByRole('cell', { name: 'segment' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: 'created' })).toBeInTheDocument();
  });

  it('heads the member with a title block and its lifecycle stage', async () => {
    serve(memberFixture('C1', { status: 'draft', version: 2 }));
    const { container } = renderDetail();
    const version = (await screen.findByText('Version', { selector: 'dt' })).nextElementSibling;
    expect(version).toHaveTextContent('2');
    const lifecycle = screen.getByRole('list', { name: 'Lifecycle' });
    expect(lifecycle.querySelector('[aria-current="step"]')).toHaveTextContent('Draft');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('asks before retiring', async () => {
    serve(memberFixture('C1', { status: 'active' }), { ok: true, value: memberFixture('C1', { status: 'retired', version: 2 }) });
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Retire' }));
    expect(mdmMock).not.toHaveBeenCalledWith('setMemberStatus', expect.anything());
    expect(screen.getByText("Retire C1? It stays in the history and can't be edited again.")).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    expect(mdmMock).toHaveBeenCalledWith('setMemberStatus', expect.objectContaining({ status: 'retired', expectedVersion: 1 }));
  });

  it('holds status moves while there are unsaved edits', async () => {
    serve(memberFixture('C1', { status: 'draft' }));
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Activate' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'Enterprise' } });
    expect(screen.getByRole('button', { name: 'Activate' })).toBeDisabled();
    expect(screen.getByText(/save or undo your changes/i)).toBeVisible();
  });

  it('announces a save and shows the saved values at once', async () => {
    serve(memberFixture('C1', { status: 'draft' }), { ok: true, value: memberFixture('C1', { status: 'draft', version: 2, values: { ...memberFixture('C1').values, segment: 'Enterprise' } }) });
    renderDetail();
    fireEvent.change(await screen.findByLabelText('Segment'), { target: { value: 'Enterprise' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved, version 2')).toBeInTheDocument();
    expect(screen.getByText('Saved, version 2').closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo changes' })).toBeNull();
  });

  it('moves focus to the held-navigation notice', async () => {
    serve(memberFixture('C1', { status: 'draft' }));
    const props = { catalog: catalogFixture(), modelCode: 'crm', entityCode: 'Customer', code: 'C1' };
    const { rerender } = render(<MemberDetail {...props} />);
    fireEvent.change(await screen.findByLabelText('Segment'), { target: { value: 'Enterprise' } });
    rerender(<MemberDetail {...props} heldNavigation />);
    const notice = screen.getByText('Save or discard your changes first').closest('[role="alert"]') as HTMLElement;
    expect(within(notice).getByRole('button', { name: 'Save' })).toHaveFocus();
  });

  it('sends one save while a save is running, however often it is submitted', async () => {
    serve(memberFixture('C1', { status: 'draft' }));
    mdmMock.mockImplementation((async (name: string) => name === 'updateMember' ? new Promise(() => {}) : name === 'getMember' ? memberFixture('C1', { status: 'draft' }) : name === 'getMemberHistory' ? [] : { rows: [], nextCursor: null }) as never);
    renderDetail();
    const save = await screen.findByRole('button', { name: 'Save' });
    fireEvent.submit(save.closest('form')!);
    fireEvent.submit(save.closest('form')!);
    await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'));
    fireEvent.submit(save.closest('form')!);
    expect(mdmMock.mock.calls.filter((c) => c[0] === 'updateMember')).toHaveLength(1);
  });

  it('never submits a read-only member', async () => {
    serve(memberFixture('C1', { status: 'retired' }));
    renderDetail();
    fireEvent.submit((await screen.findByLabelText('Name')).closest('form')!);
    expect(mdmMock).not.toHaveBeenCalledWith('updateMember', expect.anything());
  });

  it('keeps focus on Retire while the move runs', async () => {
    serve(memberFixture('C1', { status: 'active' }));
    mdmMock.mockImplementation((async (name: string) => name === 'setMemberStatus' ? new Promise(() => {}) : name === 'getMember' ? memberFixture('C1', { status: 'active' }) : name === 'getMemberHistory' ? [] : { rows: [], nextCursor: null }) as never);
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Retire' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retire' })).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByRole('button', { name: 'Retire' })).toHaveFocus();
  });

  it('shows masked fields hidden and read-only fields fixed, and saves neither', async () => {
    const catalog = catalogFixture();
    catalog.models[0].entities[1].attributes.find((a) => a.code === 'segment')!.access = 'read';
    const masked = memberFixture('C1', { status: 'draft', masked: ['revenue'] });
    delete masked.values.revenue;
    serve(masked, { ok: true, value: memberFixture('C1', { version: 2 }) });
    const { container } = render(<MemberDetail catalog={catalog} modelCode="crm" entityCode="Customer" code="C1" />);
    expect(await screen.findByLabelText('Segment')).toHaveAttribute('readonly');
    expect(screen.getByRole('img', { name: 'hidden — no access' })).toHaveTextContent('••••••');
    expect(screen.queryByRole('textbox', { name: 'Revenue' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.change(screen.getByLabelText('Founded'), { target: { value: '2020-01-02' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('updateMember', expect.objectContaining({ name: 'Renamed' })));
    const sent = mdmMock.mock.calls.find((c) => c[0] === 'updateMember')![1] as { values: Record<string, unknown> };
    expect(sent.values).toEqual({ founded: '2020-01-02' }); // only changed, writable fields
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists fields hidden in history once, above the revisions, not as changed', async () => {
    // The server masks the same never-readable fields on every entry.
    mdmMock.mockImplementation((async (name: string) => name === 'getMember' ? memberFixture('C1', { version: 2, masked: ['revenue'] }) : name === 'getMemberHistory' ? [
      { version: 2, status: 'draft', values: { segment: 'Mid' }, masked: ['revenue'], name: null, changedBy: 'b@example.com', changedAt: '2026-01-02T00:00:00Z', channel: 'ui', changeRequestId: null, approvedBy: null, restoredFrom: null },
      { version: 1, status: 'draft', values: { segment: 'SMB' }, masked: ['revenue'], name: null, changedBy: 'a@example.com', changedAt: '2026-01-01T00:00:00Z', channel: 'api', changeRequestId: null, approvedBy: null, restoredFrom: null },
    ] : { rows: [], nextCursor: null }) as never);
    renderDetail();
    const revisions = await screen.findByRole('region', { name: 'Revisions' });
    expect(within(revisions).getAllByRole('img', { name: 'hidden — no access' })).toHaveLength(1);
    expect(within(revisions).getByText(/Hidden from you: Revenue/)).toBeVisible();
    const v2 = within(revisions).getAllByRole('row')[1];
    expect(within(v2).getAllByRole('cell')[4]).not.toHaveTextContent(/revenue/i);
  });

  it('shows the refusal for a hidden required field on create', async () => {
    const catalog = catalogFixture();
    catalog.models[0].entities[1].attributes.find((a) => a.code === 'revenue')!.access = 'none';
    serve(memberFixture('X'), { ok: false, errors: [{ field: 'revenue', code: 'required', message: 'Only someone with access to Revenue can create this member' }] });
    render(<MemberDetail catalog={catalog} modelCode="crm" entityCode="Customer" />);
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'N1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create member' }));
    expect(await screen.findByText('Only someone with access to Revenue can create this member')).toBeVisible();
  });

  it('leaves fields you cannot read off the create form', async () => {
    const catalog = catalogFixture();
    catalog.models[0].entities[1].attributes.find((a) => a.code === 'revenue')!.access = 'none';
    serve(memberFixture('X'));
    render(<MemberDetail catalog={catalog} modelCode="crm" entityCode="Customer" />);
    await screen.findByLabelText('Code');
    expect(screen.queryByLabelText('Revenue')).toBeNull();
  });

  it('lists stored rule issues with rule name and message, masked ones as given', async () => {
    serve(memberFixture('C1', { validationStatus: 'warnings', validationIssues: [
      { ruleId: 'b1', ruleName: 'Revenue needed', field: 'revenue', template: '{field} is required', params: { field: 'revenue', rule: 'Revenue needed' } },
      { ruleId: null, ruleName: null, field: null, template: "An issue on a field you can't see", params: {} },
    ] }));
    const { container } = renderDetail();
    const issues = await screen.findByRole('region', { name: 'Issues' });
    expect(within(issues).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Revenue needed: Revenue is required', "An issue on a field you can't see",
    ]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows no Issues section for a member without issues', async () => {
    serve(memberFixture('C1', { validationStatus: 'valid' }));
    renderDetail();
    await screen.findByRole('region', { name: 'Revisions' });
    expect(screen.queryByRole('region', { name: 'Issues' })).toBeNull();
  });

  it('sends an unticked Yes/No as false on create', async () => {
    const catalog = catalogFixture();
    catalog.models[0].entities[1].attributes.push({ code: 'vip', name: 'VIP', dataType: 'bool', mandatory: true, defaultValue: null,
      displayOrder: 5, displayWidth: null, description: null, reference: null, length: null, precision: null, scale: null,
      isSensitive: false, access: 'write', filterable: true });
    serve(memberFixture('X'), { ok: true, value: memberFixture('N1') });
    render(<MemberDetail catalog={catalog} modelCode="crm" entityCode="Customer" />);
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'N1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create member' }));
    expect(mdmMock).toHaveBeenCalledWith('createMember', expect.objectContaining({ values: expect.objectContaining({ vip: false }) }));
  });
  describe('restoring a version', () => {
    const entry = (version: number, values: Record<string, MemberValue>, x: Partial<HistoryEntry> = {}): HistoryEntry => ({
      version, status: 'active', values, masked: [], name: 'Name C1', changedBy: 'a@example.com', changedAt: `2026-01-0${version}T00:00:00Z`,
      channel: 'ui', changeRequestId: null, approvedBy: null, restoredFrom: null, ...x,
    });
    // v1 had segment SMB and another revenue (hidden from this caller today); v3 is the current version.
    const history = [
      entry(3, { region: 'EMEA', segment: 'Enterprise', founded: '2020-01-02' }, { masked: ['revenue'], restoredFrom: 1, channel: 'rollback' }),
      entry(2, { region: 'EMEA', segment: 'Mid', founded: '2020-01-02' }, { masked: ['revenue'] }),
      entry(1, { region: 'EMEA', revenue: '99.0000', segment: 'SMB', founded: '2020-01-02T00:00:00' }),
    ];
    const current = (x: Partial<MemberRow> = {}) => {
      const m = memberFixture('C1', { version: 3, masked: ['revenue'], ...x }, { segment: 'Enterprise', founded: '2020-01-02' });
      delete m.values.revenue;
      return m;
    };
    function serveHistory(member: MemberRow, answers: Record<string, unknown> = {}) {
      mdmMock.mockImplementation((async (name: string) => name in answers ? answers[name]
        : name === 'getMember' ? member : name === 'getMemberHistory' ? history : name === 'getChangeRequest' ? null : { rows: [], nextCursor: null }) as never);
    }
    const restoreButtons = () => within(screen.getByRole('region', { name: 'Revisions' })).queryAllByRole('button', { name: /^Restore this version \(\d+\)$/ });
    const rowOf = (version: number) => within(screen.getByRole('region', { name: 'Revisions' })).getAllByRole('row')
      .find((r) => within(r).queryAllByRole('cell')[0]?.textContent === String(version))!;

    it('offers Restore on older versions only', async () => {
      serveHistory(current());
      const { container } = renderDetail();
      await screen.findByRole('region', { name: 'Revisions' });
      await waitFor(() => expect(restoreButtons()).toHaveLength(2));
      expect(within(rowOf(3)).queryByRole('button', { name: /^Restore this version/ })).toBeNull();
      expect(within(rowOf(1)).getByRole('button', { name: 'Restore this version (1)' })).toHaveTextContent('Restore this version');
      expect(within(rowOf(2)).getByRole('button', { name: 'Restore this version (2)' })).toBeVisible();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('offers no Restore on a retired member, to a reader, or while a change is pending', async () => {
      serveHistory(current({ status: 'retired' }));
      const { unmount } = renderDetail();
      await screen.findByRole('region', { name: 'Revisions' });
      expect(restoreButtons()).toHaveLength(0);
      unmount();

      serveHistory(current());
      const reader = render(<MemberDetail catalog={catalogFixture(false)} modelCode="crm" entityCode="Customer" code="C1" />);
      await screen.findByRole('region', { name: 'Revisions' });
      expect(restoreButtons()).toHaveLength(0);
      reader.unmount();

      serveHistory(current({ pending: { requestId: null, mine: false } }));
      renderDetail();
      await screen.findByRole('region', { name: 'Revisions' });
      expect(restoreButtons()).toHaveLength(0);
    });

    it('previews what would change, without masked fields', async () => {
      serveHistory(current());
      const { container } = renderDetail();
      await screen.findByRole('region', { name: 'Revisions' });
      fireEvent.click(within(rowOf(1)).getByRole('button', { name: /^Restore this version \(\d+\)$/ }));
      const preview = screen.getByRole('group', { name: 'Restore version 1?' });
      expect(within(preview).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Segment: Enterprise → SMB']);
      expect(preview).not.toHaveTextContent('Revenue');
      expect(within(preview).getByRole('button', { name: 'Cancel' })).toHaveFocus();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('says when nothing would change and offers no confirm', async () => {
      mdmMock.mockImplementation((async (name: string) => name === 'getMember' ? current() : name === 'getMemberHistory'
        ? [history[0], entry(2, { region: 'EMEA', segment: 'Enterprise', founded: '2020-01-02' })] : { rows: [], nextCursor: null }) as never);
      renderDetail();
      await screen.findByRole('region', { name: 'Revisions' });
      fireEvent.click(within(rowOf(2)).getByRole('button', { name: /^Restore this version \(\d+\)$/ }));
      const preview = screen.getByRole('group', { name: 'Restore version 2?' });
      expect(preview).toHaveTextContent('Nothing to change');
      expect(within(preview).queryByRole('button', { name: 'Restore' })).toBeNull();
    });

    it('restores on confirm with the current version, then reloads history', async () => {
      const restored = memberFixture('C1', { version: 4, masked: ['revenue'] }, { segment: 'SMB', founded: '2020-01-02' });
      serveHistory(current(), { rollbackMember: { ok: true, value: { applied: restored } } });
      renderDetail();
      await screen.findByRole('region', { name: 'Revisions' });
      fireEvent.click(within(rowOf(1)).getByRole('button', { name: /^Restore this version \(\d+\)$/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('rollbackMember', expect.objectContaining({
        modelCode: 'crm', entityCode: 'Customer', code: 'C1', toVersion: 1, expectedVersion: 3,
      })));
      expect(await screen.findByText('Restored version 1')).toBeInTheDocument();
      await waitFor(() => expect(mdmMock.mock.calls.filter((c) => c[0] === 'getMemberHistory')).toHaveLength(2));
      expect(screen.getByLabelText('Segment')).toHaveValue('SMB');
      expect(screen.getByRole('heading', { name: 'Revisions' })).toHaveFocus();
    });

    it('clears a failed restore’s errors when the preview is cancelled', async () => {
      serveHistory(current(), { rollbackMember: { ok: false, errors: [{ field: 'segment', code: 'forbiddenField', message: 'You cannot change Segment' }] } });
      renderDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'Restore this version (1)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      expect(await screen.findAllByText('You cannot change Segment')).not.toHaveLength(0); // in the preview and on the field
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText('You cannot change Segment')).toBeNull();
      expect(screen.getByLabelText('Segment')).not.toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByLabelText('Segment')).not.toHaveAccessibleDescription('You cannot change Segment');
    });

    it('marks a field the caller can’t change and offers no confirm', async () => {
      const catalog = catalogFixture();
      catalog.models[0].entities[1].attributes.find((a) => a.code === 'segment')!.access = 'read';
      serveHistory(current());
      render(<MemberDetail catalog={catalog} modelCode="crm" entityCode="Customer" code="C1" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Restore this version (1)' }));
      const preview = screen.getByRole('group', { name: 'Restore version 1?' });
      expect(within(preview).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Segment: Enterprise → SMB (you can\'t change this)']);
      expect(preview).toHaveTextContent('it would change a field you can\'t change');
      expect(within(preview).queryByRole('button', { name: 'Restore' })).toBeNull();
    });

    it('ignores Escape while the restore runs', async () => {
      serveHistory(current(), { rollbackMember: new Promise(() => {}) });
      renderDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'Restore this version (1)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Restore' })).toHaveAttribute('aria-busy', 'true'));
      fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
      expect(screen.getByRole('group', { name: 'Restore version 1?' })).toBeInTheDocument();
    });

    it('shows a failed restore in the preview, and closes it on Reload after a conflict', async () => {
      serveHistory(current(), { rollbackMember: { ok: false, errors: [{ field: 'segment', code: 'forbiddenField', message: 'You cannot change Segment' }] } });
      renderDetail();
      await screen.findByRole('region', { name: 'Revisions' });
      fireEvent.click(screen.getByRole('button', { name: 'Restore this version (1)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      const preview = screen.getByRole('group', { name: 'Restore version 1?' });
      expect(await within(preview).findByText('You cannot change Segment')).toBeVisible();
      expect(within(preview).getByRole('button', { name: 'Restore' })).toBeVisible();

      serveHistory(current(), { rollbackMember: { ok: false, errors: [{ field: null, code: 'conflict', message: 'Version mismatch' }] } });
      fireEvent.click(within(preview).getByRole('button', { name: 'Restore' }));
      expect(await within(preview).findByText('Someone else changed this member. Reload to see their version.')).toBeVisible();
      expect(screen.getAllByText('Someone else changed this member. Reload to see their version.')).toHaveLength(1);
      fireEvent.click(within(preview).getByRole('button', { name: 'Reload' }));
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Restore version 1?' })).toBeNull());
    });

    it('does not show errors of an earlier action in a new preview', async () => {
      serveHistory(current(), { updateMember: { ok: false, errors: [{ field: null, code: 'invalid', message: 'Earlier save failed' }] } });
      renderDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
      expect(await screen.findByText('Earlier save failed')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Restore this version (1)' }));
      expect(within(screen.getByRole('group', { name: 'Restore version 1?' })).queryByText('Earlier save failed')).toBeNull();
    });

    it('holds the confirm while the form has unsaved edits', async () => {
      serveHistory(current());
      renderDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'Restore this version (1)' }));
      const confirm = within(screen.getByRole('group', { name: 'Restore version 1?' })).getByRole('button', { name: 'Restore' });
      expect(confirm).toBeEnabled();
      fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'Edited' } });
      expect(confirm).toBeDisabled();
      fireEvent.click(confirm);
      expect(mdmMock).not.toHaveBeenCalledWith('rollbackMember', expect.anything());
    });

    it('returns focus to the entry’s Restore button on Cancel and Escape', async () => {
      serveHistory(current());
      renderDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'Restore this version (1)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByRole('button', { name: 'Restore this version (1)' })).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'Restore this version (2)' }));
      fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
      expect(screen.getByRole('button', { name: 'Restore this version (2)' })).toHaveFocus();
    });

    it('on an approval entity submits the rollback for approval', async () => {
      const catalog = catalogFixture();
      Object.assign(catalog.models[0].entities[1], { editMode: 'approval', canSubmit: true, canWrite: false });
      serveHistory(current(), { rollbackMember: { ok: true, value: { request: requestFixture('r9', { code: 'C1', channel: 'rollback', restoredFrom: 1 }) } } });
      render(<MemberDetail catalog={catalog} modelCode="crm" entityCode="Customer" code="C1" />);
      await screen.findByRole('region', { name: 'Revisions' });
      fireEvent.click(within(rowOf(1)).getByRole('button', { name: /^Restore this version \(\d+\)$/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      expect(await screen.findByText('Submitted for approval')).toBeVisible();
      expect(screen.getByRole('link', { name: 'Open request' })).toHaveAttribute('href', '#/requests/r/r9');
      expect(restoreButtons()).toHaveLength(0);
    });

    it('labels a rollback entry with the version it restored', async () => {
      serveHistory(current());
      renderDetail();
      await screen.findByRole('region', { name: 'Revisions' });
      expect(rowOf(3)).toHaveTextContent('Rolled back to version 1');
      expect(rowOf(2)).not.toHaveTextContent('Rolled back');
    });
  });
  describe('on an approval entity', () => {
    const approvalCatalog = () => {
      const c = catalogFixture();
      Object.assign(c.models[0].entities[1], { editMode: 'approval', canSubmit: true });
      return c;
    };
    function serveApproval(member: MemberRow | null, answers: Record<string, unknown> = {}) {
      mdmMock.mockImplementation((async (name: string) => name in answers ? answers[name]
        : name === 'getMember' ? member : name === 'getMemberHistory' ? [] : name === 'getChangeRequest' ? null : { rows: [], nextCursor: null }) as never);
    }
    const renderApproval = (code?: string, request?: string) =>
      render(<MemberDetail catalog={approvalCatalog()} modelCode="crm" entityCode="Customer" code={code} request={request} />);
    const detail = (x: Partial<ChangeRequestDetail> = {}): ChangeRequestDetail => ({
      ...requestFixture('r7', { code: 'C1', revision: 3 }), current: memberFixture('C1', { status: 'draft' }),
      proposed: { name: 'Proposed name', status: 'draft', values: { ...memberFixture('C1').values, segment: 'Proposed' }, masked: [] },
      changedFields: ['name', 'segment'], comments: [], attachments: [], canDecide: false, canEdit: true, ...x,
    });

    it('submits only the changed values with the base version, then shows the pending state', async () => {
      serveApproval(memberFixture('C1', { status: 'draft' }), {
        submitChangeRequest: { ok: true, value: requestFixture('r9', { code: 'C1' }) }, getChangeRequest: detail({ id: 'r9' }),
      });
      const { container } = renderApproval('C1');
      fireEvent.change(await screen.findByLabelText('Segment'), { target: { value: 'Enterprise' } });
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' }));
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('submitChangeRequest', {
        modelCode: 'crm', entityCode: 'Customer', code: 'C1', kind: 'update', baseVersion: 1, values: { segment: 'Enterprise' }, channel: 'ui',
      }));
      expect(await screen.findByText('Submitted for approval')).toBeVisible();
      expect(screen.getByText('Change pending')).toBeVisible();
      expect(screen.getByRole('link', { name: 'Open request' })).toHaveAttribute('href', '#/requests/r/r9');
      expect(await axe(container)).toHaveNoViolations();
    });

    it('shows someone else’s pending change read-only', async () => {
      serveApproval(memberFixture('C1', { status: 'draft', pending: { requestId: null, mine: false } }));
      renderApproval('C1');
      expect(await screen.findByText('Change pending')).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Open request' })).toBeNull();
      expect(screen.getByLabelText('Segment')).toHaveAttribute('readonly');
      expect(screen.getByLabelText('Name')).toHaveAttribute('readonly');
      expect(screen.queryByRole('button', { name: /submit for approval|activate/i })).toBeNull();
      expect(mdmMock).not.toHaveBeenCalledWith('getChangeRequest', expect.anything());
    });

    it('fills the requester’s own pending request from its proposal and updates it', async () => {
      serveApproval(memberFixture('C1', { status: 'draft', pending: { requestId: 'r7', mine: true } }), {
        getChangeRequest: detail(), updateChangeRequest: { ok: true, value: requestFixture('r7', { revision: 4 }) },
      });
      renderApproval('C1');
      await waitFor(() => expect(screen.getByLabelText('Segment')).toHaveValue('Proposed'));
      expect(screen.getByLabelText('Name')).toHaveValue('Proposed name');
      expect(screen.getByRole('button', { name: 'Withdraw' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
      fireEvent.change(screen.getByLabelText('Founded'), { target: { value: '2020-01-02' } });
      fireEvent.click(screen.getByRole('button', { name: 'Update request' }));
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('updateChangeRequest', {
        id: 'r7', expectedRevision: 3, name: 'Proposed name', values: { segment: 'Proposed', founded: '2020-01-02' },
      }));
    });

    it('submits a status move as a status request', async () => {
      serveApproval(memberFixture('C1', { status: 'draft' }), { submitChangeRequest: { ok: true, value: requestFixture('r9', { code: 'C1', kind: 'status' }) } });
      renderApproval('C1');
      fireEvent.click(await screen.findByRole('button', { name: 'Activate' }));
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('submitChangeRequest', {
        modelCode: 'crm', entityCode: 'Customer', code: 'C1', kind: 'status', baseVersion: 1, status: 'active', channel: 'ui',
      }));
      expect(mdmMock).not.toHaveBeenCalledWith('setMemberStatus', expect.anything());
    });

    it('submits a new member as a create request', async () => {
      serveApproval(null, { submitChangeRequest: { ok: true, value: requestFixture('r9', { code: 'N1', kind: 'create' }) } });
      renderApproval();
      fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'N1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' }));
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('submitChangeRequest', expect.objectContaining({ code: 'N1', kind: 'create', channel: 'ui' })));
      expect(mdmMock).not.toHaveBeenCalledWith('createMember', expect.anything());
    });

    it('says how a decided request ended, links an approved create to its member, and offers no edit', async () => {
      serveApproval(null, { getChangeRequest: detail({ code: 'N1', kind: 'create', current: null, state: 'approved', canEdit: false }) });
      renderApproval(undefined, 'r7');
      expect(await screen.findByText('Request approved')).toBeVisible();
      expect(screen.queryByText('Change pending')).toBeNull();
      expect(screen.getByRole('link', { name: 'Open member' })).toHaveAttribute('href', '#/m/crm/e/Customer/c/N1');
      expect(screen.queryByRole('button', { name: /update request|withdraw|submit for approval/i })).toBeNull();
    });

    it('says a withdrawn update request is withdrawn', async () => {
      serveApproval(memberFixture('C1', { status: 'draft', pending: { requestId: 'r7', mine: true } }), { getChangeRequest: detail({ state: 'withdrawn', canEdit: false }) });
      renderApproval('C1');
      expect(await screen.findByText('Request withdrawn')).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Open member' })).toBeNull();
    });

    it('is not dirty after a submit while the request loads', async () => {
      serveApproval(memberFixture('C1', { status: 'draft' }), {
        submitChangeRequest: { ok: true, value: requestFixture('r9', { code: 'C1' }) }, getChangeRequest: new Promise(() => {}),
      });
      const onDirtyChange = vi.fn();
      render(<MemberDetail catalog={approvalCatalog()} modelCode="crm" entityCode="Customer" code="C1" onDirtyChange={onDirtyChange} />);
      fireEvent.change(await screen.findByLabelText('Segment'), { target: { value: 'Enterprise' } });
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
      fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' }));
      expect(await screen.findByText('Submitted for approval')).toBeVisible();
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('getChangeRequest', { id: 'r9' }));
      expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    });

    it('does not submit an unchanged member', async () => {
      serveApproval(memberFixture('C1', { status: 'draft' }));
      renderApproval('C1');
      const submit = await screen.findByRole('button', { name: 'Submit for approval' });
      expect(submit).toBeDisabled();
      fireEvent.change(screen.getByLabelText('Segment'), { target: { value: 'Enterprise' } });
      expect(submit).toBeEnabled();
    });

    it('treats a malformed request answer as missing instead of crashing', async () => {
      serveApproval(memberFixture('C1', { status: 'draft', pending: { requestId: 'r7', mine: true } }), { getChangeRequest: { id: 'r7' } });
      renderApproval('C1');
      expect(await screen.findByText('The request is gone or you can no longer see it.')).toBeVisible();
      expect(screen.getByLabelText('Segment')).toHaveAttribute('readonly');
    });

    it('starts a clean new member when the route drops the request', async () => {
      serveApproval(null, { getChangeRequest: detail({ code: 'N1', kind: 'create', current: null }) });
      const props = { catalog: approvalCatalog(), modelCode: 'crm', entityCode: 'Customer' };
      const { rerender } = render(<MemberDetail {...props} request="r7" />);
      await waitFor(() => expect(screen.getByLabelText('Code')).toHaveValue('N1'));
      rerender(<MemberDetail {...props} />);
      expect(screen.getByLabelText('Code')).toHaveValue('');
      expect(screen.getByLabelText('Code')).not.toHaveAttribute('readonly');
      expect(screen.getByRole('button', { name: 'Submit for approval' })).toBeVisible();
    });

    it('edits a create request opened from its route', async () => {
      serveApproval(null, {
        getChangeRequest: detail({ code: 'N1', kind: 'create', current: null }), updateChangeRequest: { ok: true, value: requestFixture('r7') },
      });
      renderApproval(undefined, 'r7');
      await waitFor(() => expect(screen.getByLabelText('Code')).toHaveValue('N1'));
      expect(screen.getByLabelText('Code')).toHaveAttribute('readonly');
      fireEvent.click(screen.getByRole('button', { name: 'Update request' }));
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('updateChangeRequest', expect.objectContaining({ id: 'r7', expectedRevision: 3, name: 'Proposed name' })));
    });
  });

  describe('possible duplicates', () => {
    const ruleCatalog = () => {
      const c = catalogFixture();
      c.models[0].entities[1].duplicateRules = [{ id: 'r1', name: 'Same name', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.85 }] }];
      return c;
    };
    function serveDup(found: () => Promise<unknown>) {
      mdmMock.mockImplementation((async (name: string) => {
        switch (name) {
          case 'getMember': return memberFixture('C1');
          case 'getMemberHistory': return [];
          case 'queryMembers': return { rows: [], nextCursor: null };
          case 'findDuplicates': return found();
          default: return { ok: true, value: memberFixture('C1', { version: 2 }) };
        }
      }) as never);
    }
    const dupCalls = () => mdmMock.mock.calls.filter((c) => c[0] === 'findDuplicates').map((c) => c[1]);
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => vi.useRealTimers());

    it('checks the member being edited, without listing itself, and shows matches under the fields', async () => {
      serveDup(async () => ({ matches: [{ code: 'C9', name: 'Name C1', status: 'active', score: 1, rules: ['Same name'] }], truncated: false }));
      const { container } = render(<MemberDetail catalog={ruleCatalog()} modelCode="crm" entityCode="Customer" code="C1" />);
      await screen.findByLabelText('Revenue');
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(dupCalls()[0]).toEqual(expect.objectContaining({ modelCode: 'crm', entityCode: 'Customer', code: 'C1', name: 'Name C1' }));
      expect(await screen.findByRole('link', { name: 'C9 · Name C1 · 100%' })).toBeVisible();
      // Below the action row: a late-arriving notice must not push the button the user is about to press.
      const save = screen.getByRole('button', { name: /^(Save|Submit for approval)$/ });
      expect(save.compareDocumentPosition(screen.getByRole('link', { name: 'C9 · Name C1 · 100%' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Other' } });
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(dupCalls().at(-1)).toEqual(expect.objectContaining({ code: 'C1', name: 'Other' }));
      vi.useRealTimers();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('a failed check shows nothing and Save still works', async () => {
      serveDup(() => Promise.reject(new Error('boom')));
      render(<MemberDetail catalog={ruleCatalog()} modelCode="crm" entityCode="Customer" />);
      fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'N1' } });
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme' } });
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(dupCalls()).toHaveLength(1);
      expect(dupCalls()[0]).not.toHaveProperty('code');
      expect(screen.queryByText('Possible duplicates')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Create member' }));
      await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('createMember', expect.objectContaining({ code: 'N1', name: 'Acme' })));
    });
  });

  describe('on a locked model', () => {
    it('a non-administrator sees the member read-only, with the reason', async () => {
      serve(memberFixture('C1', { status: 'draft' }));
      const { container } = render(<MemberDetail catalog={lockedCatalogFixture(false)} modelCode="crm" entityCode="Customer" code="C1" />);
      expect(await screen.findByText(/Locked by boss@example\.com since .+\. Only model administrators can change members until it is unlocked\./)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      expect(screen.queryByRole('group', { name: 'Change status' })).toBeNull();
      expect(screen.getByLabelText('Name')).toHaveAttribute('readonly');
      expect(screen.queryByRole('button', { name: /Restore this version/ })).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('a model administrator can still save', async () => {
      serve(memberFixture('C1', { status: 'draft' }));
      render(<MemberDetail catalog={lockedCatalogFixture(true)} modelCode="crm" entityCode="Customer" code="C1" />);
      expect(await screen.findByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('shows the server\'s refusal when a write slips through', async () => {
      serve(memberFixture('C1', { status: 'draft' }), { ok: false, errors: [{ field: null, code: 'locked', message: 'Model crm is locked by boss@example.com since 2026-12-16T09:00:00.000Z' }] });
      renderDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
      expect(await screen.findByText('Model crm is locked by boss@example.com since 2026-12-16T09:00:00.000Z')).toBeVisible();
    });
  });
});
