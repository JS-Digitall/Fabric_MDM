import { render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { AppShell } from './AppShell';
import { formatDateTime } from '@/ui';
import { catalogFixture, hierarchyCatalogFixture, lockedCatalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const noJobs = { jobs: [], outbox: { pending: 0, done: 0, dead: 0 } };
/** The catalog for getCatalog, no jobs for listJobs (the admin home page asks), no business rules or model versions, `rest` for anything else. */
const answer = (catalog: unknown, rest: unknown = catalog) => async (name: string) =>
  (name === 'getCatalog' ? catalog : name === 'listJobs' ? noJobs : name === 'listBusinessRules' ? { ok: true, value: [] } : name === 'listModelVersions' ? [] : rest) as never;

describe('AppShell', () => {
  beforeEach(() => {
    mdmMock.mockReset();
    window.location.hash = '';
  });

  it('lists models, and the entities of the current model, from the catalog', async () => {
    mdmMock.mockImplementation(answer(catalogFixture()));
    window.location.hash = '#/m/crm';
    const { container } = render(<AppShell />);
    const nav = await screen.findByRole('navigation', { name: /models/i });
    expect(nav).toHaveTextContent('CRM');
    expect(screen.getByRole('link', { name: 'Customer' })).toHaveAttribute('href', '#/m/crm/e/Customer');
    expect(screen.getByText('admin@example.com')).toBeVisible();
    expect(screen.getByRole('button', { name: 'My access' })).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('getCatalog', {});
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows where you are: breadcrumb and current rail item', async () => {
    mdmMock.mockImplementation(answer(catalogFixture(), { rows: [], nextCursor: null }));
    window.location.hash = '#/m/crm/e/Customer';
    const { container } = render(<AppShell />);
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbs).toHaveTextContent('CRM/Customer');
    expect(crumbs.querySelector('[aria-current="page"]')).toHaveTextContent('Customer');
    expect(screen.getByRole('navigation', { name: /models/i }).querySelector('a[aria-current="page"]')).toHaveTextContent('Customer');
    // The member grid has its own spec; check the shell's parts here.
    expect(await axe(container.querySelector('header')!)).toHaveNoViolations();
    expect(await axe(screen.getByRole('navigation', { name: /models/i }))).toHaveNoViolations();
  });

  it('lists the current model\'s hierarchies and opens the tree view', async () => {
    mdmMock.mockImplementation(answer(hierarchyCatalogFixture(), { nodes: [], nextCursor: null, hasNone: false }));
    window.location.hash = '#/m/pim/h/ProductTree';
    render(<AppShell />);
    const nav = await screen.findByRole('navigation', { name: /models/i });
    expect(nav.querySelector('a[aria-current="page"]')).toHaveTextContent('Product tree');
    expect(await screen.findByRole('tree', { name: 'Product tree' })).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('getHierarchyChildren', { modelCode: 'pim', hierarchyCode: 'ProductTree', parent: null, pageSize: 100 });
  });

  it('hides "New model" from non-admins', async () => {
    mdmMock.mockResolvedValue(catalogFixture(false));
    render(<AppShell />);
    await screen.findByRole('navigation', { name: /models/i });
    expect(screen.queryByRole('button', { name: /create model/i })).toBeNull();
  });

  it('shows the Security rail item to admins only', async () => {
    mdmMock.mockImplementation(answer(catalogFixture()));
    const { unmount } = render(<AppShell />);
    expect(await screen.findByRole('link', { name: 'Security' })).toHaveAttribute('href', '#/security');
    unmount();
    mdmMock.mockResolvedValue(catalogFixture(false)); // a steward: no admin reach anywhere
    render(<AppShell />);
    await screen.findByRole('navigation', { name: /models/i });
    expect(screen.queryByRole('link', { name: 'Security' })).toBeNull();
  });

  it('links to change requests with the count waiting for me', async () => {
    mdmMock.mockImplementation(answer(catalogFixture(), { rows: [], nextCursor: null, total: 3 }));
    render(<AppShell />);
    const link = await screen.findByRole('link', { name: /^Change requests/ });
    expect(link).toHaveAccessibleName('Change requests, 3 waiting for you');
    expect(link).toHaveAttribute('href', '#/requests');
    expect(mdmMock).toHaveBeenCalledWith('listChangeRequests', { view: 'toDecide', pageSize: 1 });
  });

  it('shows no count when nothing waits or the count fails', async () => {
    mdmMock.mockImplementation(async (name: string) => {
      if (name === 'getCatalog') return catalogFixture() as never;
      if (name === 'listJobs') return noJobs as never;
      throw new Error('Forbidden: nope');
    });
    render(<AppShell />);
    expect(await screen.findByRole('link', { name: 'Change requests' })).toBeVisible();
  });

  it('shows background jobs on the home page to global administrators only', async () => {
    mdmMock.mockImplementation(answer(catalogFixture(), { total: 0 }));
    const { unmount } = render(<AppShell />);
    expect(await screen.findByRole('heading', { name: 'Background jobs' })).toBeVisible();
    unmount();
    mdmMock.mockReset();
    mdmMock.mockImplementation(async (name: string) => (name === 'getCatalog' ? catalogFixture(false) : { total: 0 }) as never);
    render(<AppShell />);
    await screen.findByRole('navigation', { name: /models/i });
    expect(screen.queryByRole('heading', { name: 'Background jobs' })).toBeNull();
    expect(mdmMock).not.toHaveBeenCalledWith('listJobs', {});
  });

  it('shows an actionable error when the catalog cannot load', async () => {
    mdmMock.mockRejectedValue(new Error('Forbidden: nope'));
    render(<AppShell />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
    expect(screen.getByRole('button', { name: /try again/i })).toBeEnabled();
  });

  it('shows who locked the model, since when and why, on every page of a locked model', async () => {
    mdmMock.mockImplementation(answer(lockedCatalogFixture(false)));
    window.location.hash = '#/m/crm';
    const { container } = render(<AppShell />);
    const banner = await screen.findByText(`Locked by boss@example.com since ${formatDateTime('2026-12-16T09:00:00.000Z')}`);
    expect(banner.closest('[role="status"]')).toHaveTextContent('Month-end close');
    expect(await axe(container.querySelector('header')!.parentElement!.querySelector('[role="status"]')!)).toHaveNoViolations();
    window.location.hash = '#/';
    await waitFor(() => expect(screen.queryByText(/Locked by/)).toBeNull()); // the home page belongs to no model
  });

  it('shows no banner on an open model', async () => {
    mdmMock.mockImplementation(answer(catalogFixture()));
    window.location.hash = '#/m/crm';
    render(<AppShell />);
    await screen.findByRole('navigation', { name: /models/i });
    expect(screen.queryByText(/Locked by/)).toBeNull();
  });
});
