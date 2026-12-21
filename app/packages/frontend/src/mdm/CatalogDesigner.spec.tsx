import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { CatalogDesigner } from './CatalogDesigner';
import { catalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
vi.mock('./BusinessRules', () => ({ BusinessRules: () => <p>Business rules editor</p> })); // tested in BusinessRules.spec
vi.mock('./ModelLock', () => ({ ModelLock: () => <p>Lock and versions</p> })); // tested in ModelLock.spec
const mdmMock = vi.mocked(mdm);

describe('CatalogDesigner', () => {
  beforeEach(() => mdmMock.mockReset());

  it('creates a model', async () => {
    mdmMock.mockResolvedValue({ ok: true, value: { code: 'crm2', name: 'CRM', description: null, entities: [], canAdmin: true, owners: [], hierarchies: [], lock: null } });
    const onChanged = vi.fn();
    const { container } = render(<CatalogDesigner catalog={catalogFixture()} onChanged={onChanged} />);
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'crm2' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'CRM' } });
    fireEvent.click(screen.getByRole('button', { name: /create model/i }));
    expect(mdmMock).toHaveBeenCalledWith('createModel', { code: 'crm2', name: 'CRM' });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows a field error linked to its input', async () => {
    mdmMock.mockResolvedValue({ ok: false, errors: [{ field: 'code', code: 'invalid', message: 'Use a letter first' }] });
    render(<CatalogDesigner catalog={catalogFixture()} onChanged={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '9x' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: /create model/i }));
    expect(await screen.findByLabelText('Code')).toHaveAccessibleDescription('Use a letter first Becomes the SQL schema name');
    expect(screen.getByLabelText('Code')).toHaveAttribute('aria-invalid', 'true');
  });

  it('lists models in a table that links to each model', async () => {
    const { container } = render(<CatalogDesigner catalog={catalogFixture()} onChanged={vi.fn()} />);
    const table = screen.getByRole('table', { name: 'Models' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByRole('link', { name: 'CRM' })).toHaveAttribute('href', '#/m/crm');
    expect(within(rows[0]).getByRole('cell', { name: '2' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows entities and attributes of a model, with scope pickers for admins', async () => {
    const { container } = render(<CatalogDesigner catalog={catalogFixture()} model="crm" onChanged={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'CRM' })).toBeVisible();
    expect(screen.getByRole('heading', { name: /customer/i })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'Revenue' })).toBeVisible();
    expect(screen.getByLabelText(/scope dimension 1/i)).toBeVisible();
    expect(screen.getByRole('button', { name: /create entity/i })).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });
  it('marks a default the admin may not see as hidden', () => {
    const catalog = catalogFixture();
    const revenue = catalog.models[0].entities[1].attributes.find((a) => a.code === 'revenue')!;
    Object.assign(revenue, { access: 'none', defaultValue: null });
    render(<CatalogDesigner catalog={catalog} model="crm" onChanged={vi.fn()} />);
    const row = screen.getByRole('row', { name: /Revenue/ });
    expect(within(row).getByRole('img', { name: 'hidden — no access' })).toBeInTheDocument();
  });

  it('offers attribute changes to admins only', () => {
    const { unmount } = render(<CatalogDesigner catalog={catalogFixture()} model="crm" onChanged={vi.fn()} />);
    expect(screen.getByRole('form', { name: 'Change an attribute of Customer' })).toBeVisible();
    unmount();
    render(<CatalogDesigner catalog={catalogFixture(false)} model="crm" onChanged={vi.fn()} />);
    expect(screen.queryByRole('form', { name: /change an attribute/i })).toBeNull();
  });

  it('switches an entity to approval, and shows a refusal', async () => {
    mdmMock.mockResolvedValueOnce({ ok: true, value: catalogFixture().models[0].entities[1] });
    const onChanged = vi.fn();
    render(<CatalogDesigner catalog={catalogFixture()} model="crm" onChanged={onChanged} />);
    const customer = screen.getByRole('region', { name: /customer/i });
    fireEvent.click(within(customer).getByRole('checkbox', { name: 'Changes need approval' }));
    expect(mdmMock).toHaveBeenCalledWith('setEditMode', { modelCode: 'crm', entityCode: 'Customer', editMode: 'approval' });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    mdmMock.mockResolvedValueOnce({ ok: false, errors: [{ field: null, code: 'invalid', message: '2 change requests are still open' }] });
    fireEvent.click(within(customer).getByRole('checkbox', { name: 'Changes need approval' }));
    expect(await within(customer).findByText('2 change requests are still open')).toBeVisible();
  });

  it('shows the duplicate rules of an entity to admins', () => {
    const catalog = catalogFixture();
    catalog.models[0].entities[1].duplicateRules = [{ id: 'r1', name: 'Same segment', fields: [{ field: 'segment', method: 'exact' }] }];
    render(<CatalogDesigner catalog={catalog} model="crm" onChanged={vi.fn()} />);
    const customer = screen.getByRole('region', { name: /customer/i });
    expect(within(customer).getByRole('heading', { name: 'Duplicate rules' })).toBeVisible();
    expect(within(customer).getByText('Same segment: Segment (Exact)')).toBeVisible();
  });

  it('shows business rules to admins only', () => {
    const { unmount } = render(<CatalogDesigner catalog={catalogFixture()} model="crm" onChanged={vi.fn()} />);
    expect(within(screen.getByRole('region', { name: /customer/i })).getByText('Business rules editor')).toBeVisible();
    unmount();
    render(<CatalogDesigner catalog={catalogFixture(false)} model="crm" onChanged={vi.fn()} />);
    expect(screen.queryByText('Business rules editor')).toBeNull();
  });

  it('mounts lock and versions on the model page', () => {
    render(<CatalogDesigner catalog={catalogFixture(false)} model="crm" onChanged={vi.fn()} />);
    expect(screen.getByText('Lock and versions')).toBeVisible();
  });
});
