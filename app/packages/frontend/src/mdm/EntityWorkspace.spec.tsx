import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { AppShell } from './AppShell';
import { catalogFixture, memberFixture } from './fixtures';
import { setNavigationGuard } from './route';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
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
});
