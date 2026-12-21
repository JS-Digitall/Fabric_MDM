import { fireEvent, render, screen, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { SecurityScreen } from './SecurityScreen';
import { securityCatalog } from './testing';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

function serve() {
  mdmMock.mockImplementation((async (name: string) => {
    switch (name) {
      case 'listAccess': return [];
      case 'getFieldAccess': return [];
      case 'getSecurityLog': return { entries: [], next: null };
      default: return [];
    }
  }) as never);
}

describe('SecurityScreen', () => {
  beforeEach(() => { mdmMock.mockReset(); serve(); });

  it('lists all models, each model and its entities for a global admin; axe passes on each tab', async () => {
    const { container } = render(<SecurityScreen catalog={securityCatalog()} model="crm" entity="Customer" onChanged={vi.fn()} />);
    const tree = screen.getByRole('navigation', { name: 'Security scope' });
    expect(within(tree).getByRole('link', { name: '(all models)' })).toHaveAttribute('href', '#/security');
    expect(within(tree).getByRole('link', { name: '(whole model)' })).toHaveAttribute('href', '#/security/m/crm');
    expect(within(tree).getByRole('link', { name: 'Customer' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: 'Customer' })).toBeVisible();
    expect(screen.getByLabelText('Owners')).toBeVisible();
    for (const tab of ['Access', 'Field access', 'Change log']) {
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      expect(screen.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
      await screen.findByRole('tabpanel');
      expect(await axe(container)).toHaveNoViolations();
    }
  });

  it('owners show the saved, normalized list', async () => {
    mdmMock.mockImplementation((async (name: string) => (name === 'setOwners' ? { ok: true, value: ['a@x.com'] } : name === 'getSecurityLog' ? { entries: [], next: null } : [])) as never);
    const c = securityCatalog();
    const { rerender } = render(<SecurityScreen catalog={c} model="crm" entity={null} onChanged={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Owners'), { target: { value: 'A@X.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save owners' }));
    await screen.findByRole('button', { name: 'Save owners' });
    const saved = securityCatalog();
    saved.models[0].owners = ['a@x.com'];
    rerender(<SecurityScreen catalog={saved} model="crm" entity={null} onChanged={vi.fn()} />);
    expect(screen.getByLabelText('Owners')).toHaveValue('a@x.com');
  });

  it('offers only Access and Change log above the entity level', () => {
    render(<SecurityScreen catalog={securityCatalog()} model={null} entity={null} onChanged={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'All models' })).toBeVisible();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Access', 'Change log']);
  });

  it('shows an entity admin only their entities, without a change log', () => {
    const c = securityCatalog(false);
    c.models[0].entities[1].canAdmin = true;
    render(<SecurityScreen catalog={c} model="crm" entity="Customer" onChanged={vi.fn()} />);
    const tree = screen.getByRole('navigation', { name: 'Security scope' });
    expect(within(tree).queryByRole('link', { name: '(all models)' })).toBeNull();
    expect(within(tree).queryByRole('link', { name: '(whole model)' })).toBeNull();
    expect(within(tree).queryByRole('link', { name: 'Region' })).toBeNull();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Access', 'Field access']);
  });
});
