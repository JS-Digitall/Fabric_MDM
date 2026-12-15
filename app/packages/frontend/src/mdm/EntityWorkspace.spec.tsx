import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { AppShell } from './AppShell';
import { catalogFixture, memberFixture } from './fixtures';
import { setNavigationGuard } from './route';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
// jsdom has no showModal/close.
HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });
const customerQueries = () => mdmMock.mock.calls.filter((c) => c[0] === 'queryMembers' && (c[1] as { entityCode: string }).entityCode === 'Customer').length;

function go(hash: string) {
  act(() => {
    window.history.pushState(null, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

describe('EntityWorkspace', () => {
  beforeEach(() => {
    mdmMock.mockReset();
    mdmMock.mockImplementation((async (name: string, input: { code?: string; entityCode?: string }) => {
      switch (name) {
        case 'getCatalog': return catalogFixture();
        case 'queryMembers': return { rows: input.entityCode === 'Region' ? [memberFixture('EMEA')] : [memberFixture('C1'), memberFixture('C2')], nextCursor: null };
        case 'getMember': return memberFixture(input.code!);
        case 'getMemberHistory': return [];
        default: return undefined;
      }
    }) as never);
  });
  afterEach(() => { setNavigationGuard(null); window.innerWidth = 1024; });

  it('shows list and detail side by side on wide screens and keeps the list mounted', async () => {
    window.innerWidth = 1440;
    window.history.replaceState(null, '', '#/m/crm/e/Customer/c/C1');
    render(<AppShell />);
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Name C1');
    expect(await screen.findByRole('searchbox', { name: /search members/i })).toBeVisible();
    go('#/m/crm/e/Customer/c/C2');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Name C2'));
    expect(customerQueries()).toBe(1);
  });

  it('closes the side detail with its Close link or Escape, and moves focus into it on open', async () => {
    window.innerWidth = 1440;
    window.history.replaceState(null, '', '#/m/crm/e/Customer/c/C1');
    render(<AppShell />);
    expect(await screen.findByRole('link', { name: 'Close member' })).toHaveAttribute('href', '#/m/crm/e/Customer');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Name C1' })).toHaveFocus());
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Escape' });
    await waitFor(() => expect(window.location.hash).toBe('#/m/crm/e/Customer'));
  });

  it('Escape in the retire question cancels the question, not the side detail', async () => {
    window.innerWidth = 1440;
    window.history.replaceState(null, '', '#/m/crm/e/Customer/c/C1');
    render(<AppShell />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retire' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Retire' })).toBeVisible();
    expect(window.location.hash).toBe('#/m/crm/e/Customer/c/C1');
  });

  it('shows only the detail, with a way back, on narrow screens', async () => {
    window.innerWidth = 1024;
    window.history.replaceState(null, '', '#/m/crm/e/Customer/c/C1');
    render(<AppShell />);
    expect(await screen.findByRole('link', { name: /back to list/i })).toHaveAttribute('href', '#/m/crm/e/Customer');
    expect(screen.queryByRole('searchbox', { name: /search members/i })).toBeNull();
  });

  it('keeps unsaved edits when navigation is attempted, until they are discarded', async () => {
    window.innerWidth = 1440;
    window.history.replaceState(null, '', '#/m/crm/e/Customer/c/C1');
    render(<AppShell />);
    const name = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Edited' } });
    go('#/m/crm/e/Customer/c/C2');
    expect(await screen.findByText('Save or discard your changes first')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Edited');
    expect(window.location.hash).toBe('#/m/crm/e/Customer/c/C1');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Name C2'));
  });

  describe('unsaved grid edits', () => {
    const cell = (code: string, col: string) => document.querySelector(`.ag-row[row-id="id-${code}"] [col-id="${col}"]`) as HTMLElement;
    async function editGrid() {
      await waitFor(() => expect(cell('C1', 'segment')).toBeTruthy(), { timeout: 5000 });
      fireEvent.doubleClick(cell('C1', 'segment'), { detail: 2 });
      const input = await waitFor(() => { const i = cell('C1', 'segment').querySelector('input'); expect(i).not.toBeNull(); return i!; });
      fireEvent.input(input, { target: { value: 'ENT' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(await screen.findByText('1 row changed')).toBeVisible();
    }

    it('holds navigation to another entity and navigates on Discard', async () => {
      window.innerWidth = 1440;
      window.history.replaceState(null, '', '#/m/crm/e/Customer');
      render(<AppShell />);
      await editGrid();
      go('#/m/crm/e/Region');
      expect(await screen.findByRole('dialog', { name: 'Discard unsaved grid changes?' })).toBeVisible();
      expect(screen.getByText('1 row has changes that are not saved.')).toBeVisible();
      expect(window.location.hash).toBe('#/m/crm/e/Customer');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(window.location.hash).toBe('#/m/crm/e/Region'));
      expect(await screen.findByText('Name EMEA')).toBeVisible();
    });

    it('lets a wide screen open a member of the same entity and keeps the edits and the guard', async () => {
      window.innerWidth = 1440;
      window.history.replaceState(null, '', '#/m/crm/e/Customer');
      render(<AppShell />);
      await editGrid();
      go('#/m/crm/e/Customer/c/C1');
      expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Name C1');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByText('1 row changed')).toBeVisible();
      go('#/m/crm/e/Region'); // still protected after the pass-through
      expect(await screen.findByRole('dialog', { name: 'Discard unsaved grid changes?' })).toBeVisible();
    });

    it('lets a wide screen go from a member to the same entity list', async () => {
      window.innerWidth = 1440;
      window.history.replaceState(null, '', '#/m/crm/e/Customer/c/C1');
      render(<AppShell />);
      await editGrid();
      go('#/m/crm/e/Customer');
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull());
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByText('1 row changed')).toBeVisible();
    });

    it('asks about the grid edits after the detail is discarded, instead of dropping them', async () => {
      window.innerWidth = 1440;
      window.history.replaceState(null, '', '#/m/crm/e/Customer/c/C1');
      render(<AppShell />);
      await editGrid();
      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Edited' } });
      go('#/m/crm/e/Region');
      expect(await screen.findByText('Save or discard your changes first')).toBeVisible();
      fireEvent.click(within(screen.getByRole('complementary', { name: 'Member' })).getByRole('button', { name: 'Discard' }));
      expect(await screen.findByRole('dialog', { name: 'Discard unsaved grid changes?' })).toBeVisible();
      expect(screen.getByText('1 row changed')).toBeVisible();
      expect(window.location.hash).toBe('#/m/crm/e/Customer/c/C1');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(window.location.hash).toBe('#/m/crm/e/Region'));
    });

    it('lets a narrow screen open a member of the same entity and keeps the hidden grid edits', async () => {
      window.innerWidth = 1024;
      window.history.replaceState(null, '', '#/m/crm/e/Customer');
      render(<AppShell />);
      await editGrid();
      go('#/m/crm/e/Customer/c/C1');
      expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Name C1');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('searchbox', { name: /search members/i })).toBeNull(); // the grid is hidden
      go('#/m/crm/e/Customer');
      expect(await screen.findByText('1 row changed')).toBeVisible();
      go('#/m/crm/e/Region');
      expect(await screen.findByRole('dialog', { name: 'Discard unsaved grid changes?' })).toBeVisible();
    });

    it('keeps grid edits and the guard when the window narrows with a member open', async () => {
      window.innerWidth = 1440;
      window.history.replaceState(null, '', '#/m/crm/e/Customer/c/C1');
      render(<AppShell />);
      await editGrid();
      act(() => { window.innerWidth = 1024; window.dispatchEvent(new Event('resize')); });
      expect(await screen.findByRole('link', { name: /back to list/i })).toBeVisible();
      expect(screen.queryByRole('complementary', { name: 'Member' })).toBeNull();
      go('#/m/crm/e/Region');
      expect(await screen.findByRole('dialog', { name: 'Discard unsaved grid changes?' })).toBeVisible();
      expect(screen.getByText('1 row has changes that are not saved.')).toBeVisible();
      expect(window.location.hash).toBe('#/m/crm/e/Customer/c/C1');
    });

    it('Keep editing closes the dialog and stays', async () => {
      window.innerWidth = 1024;
      window.history.replaceState(null, '', '#/m/crm/e/Customer');
      render(<AppShell />);
      await editGrid();
      go('#/m/crm/e/Region');
      fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(window.location.hash).toBe('#/m/crm/e/Customer');
      expect(screen.getByText('1 row changed')).toBeVisible();
    });
  });
});
