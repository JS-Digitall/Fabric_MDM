import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { AppShell } from './AppShell';
import { catalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

describe('AppShell', () => {
  beforeEach(() => {
    mdmMock.mockReset();
    window.location.hash = '';
  });

  it('lists models and entities from the catalog', async () => {
    mdmMock.mockResolvedValue(catalogFixture());
    const { container } = render(<AppShell />);
    const nav = await screen.findByRole('navigation', { name: /models/i });
    expect(nav).toHaveTextContent('CRM');
    expect(screen.getByRole('link', { name: 'Customer' })).toHaveAttribute('href', '#/m/crm/e/Customer');
    expect(screen.getByText('admin@example.com')).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('getCatalog', {});
    expect(await axe(container)).toHaveNoViolations();
  });

  it('hides "New model" from non-admins', async () => {
    mdmMock.mockResolvedValue(catalogFixture(false));
    render(<AppShell />);
    await screen.findByRole('navigation', { name: /models/i });
    expect(screen.queryByRole('button', { name: /create model/i })).toBeNull();
  });

  it('shows an actionable error when the catalog cannot load', async () => {
    mdmMock.mockRejectedValue(new Error('Forbidden: nope'));
    render(<AppShell />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
    expect(screen.getByRole('button', { name: /try again/i })).toBeEnabled();
  });
});
