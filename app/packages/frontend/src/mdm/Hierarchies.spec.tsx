import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyReleaseDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Hierarchies } from './Hierarchies';
import { hierarchyCatalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
// jsdom has no showModal/close.
HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });

type Calls = Record<string, (input: never) => unknown>;
const serve = (calls: Calls) => mdmMock.mockImplementation((async (name: string, input: never) => {
  if (calls[name]) return calls[name](input);
  throw new Error(`unexpected ${name}`);
}) as never);
const setup = (admin = true) => {
  const catalog = hierarchyCatalogFixture(admin);
  const onSaved = vi.fn();
  return { ...render(<Hierarchies catalog={catalog} model={catalog.models[1]} onSaved={onSaved} />), onSaved };
};
const optionValues = (label: string) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.value);
const release = (n: number): HierarchyReleaseDto => ({
  modelCode: 'pim', hierarchyCode: 'ProductTree', number: n, publishedBy: 'admin@example.com', publishedAt: '2026-12-15T10:00:00.000Z', nodeCount: 42, note: null, modelVersion: null,
});

describe('Hierarchies', () => {
  beforeEach(() => { mdmMock.mockReset(); });

  it('lists hierarchies with their levels and a link to the tree', async () => {
    const { container } = setup();
    expect(screen.getByRole('heading', { name: 'Hierarchies' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Product tree' })).toHaveAttribute('href', '#/m/pim/h/ProductTree');
    expect(screen.getByText('Product → Category → Category (recursive)')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('offers only the reference attributes of the current top entity, then sends exactly the definition', async () => {
    const save = vi.fn(() => ({ ok: true, value: hierarchyCatalogFixture().models[1].hierarchies[0] }));
    serve({ saveHierarchy: save });
    const { container, onSaved } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add hierarchy' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: ' Cats ' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Categories' } });
    fireEvent.change(screen.getByLabelText('Leaf entity'), { target: { value: 'Product' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add level' }));
    expect(optionValues('Level 2')).toEqual(['category', 'region']);
    fireEvent.change(screen.getByLabelText('Level 2'), { target: { value: 'category' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add level' }));
    expect(optionValues('Level 3')).toEqual(['parent']);
    expect(screen.getByRole('status')).toHaveTextContent('Product → Category → Category (recursive)');
    // a recursive step is the top: nothing goes above it
    expect(screen.getByRole('button', { name: 'Add level' })).toBeDisabled();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Save hierarchy' }));
    expect(save).toHaveBeenCalledWith({
      modelCode: 'pim', code: 'Cats', name: 'Categories', description: null,
      leaf: { modelCode: 'pim', entityCode: 'Product' }, steps: [{ attributeCode: 'category' }, { attributeCode: 'parent' }],
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('changing a lower level drops the levels above it', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Product tree' }));
    expect(screen.getByLabelText('Code')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Level 3')).toHaveValue('parent');
    fireEvent.change(screen.getByLabelText('Level 2'), { target: { value: 'region' } });
    expect(screen.queryByLabelText('Level 3')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Product → Region');
    // Region has no reference attributes
    expect(screen.getByRole('button', { name: 'Add level' })).toBeDisabled();
  });

  it('shows field errors from save', async () => {
    serve({ saveHierarchy: () => ({ ok: false, errors: [
      { field: 'code', code: 'duplicate', message: 'Entity Product already exists' },
      { field: 'steps', code: 'invalid', message: 'A hierarchy has 1 to 9 steps.' },
    ] }) });
    const { container, onSaved } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add hierarchy' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'Product' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save hierarchy' }));
    expect(await screen.findByText('A hierarchy has 1 to 9 steps.')).toBeVisible();
    expect(screen.getByLabelText('Code')).toHaveAccessibleDescription(expect.stringContaining('Entity Product already exists'));
    expect(onSaved).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('deletes a hierarchy after confirming', async () => {
    const del = vi.fn(() => ({ ok: true, value: null }));
    serve({ deleteHierarchy: del });
    const { onSaved } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete hierarchy' }));
    expect(del).toHaveBeenCalledWith({ modelCode: 'pim', code: 'ProductTree' });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('publishes a release and lists the releases', async () => {
    let releases = [release(1)];
    const publish = vi.fn(() => { releases = [release(2), ...releases]; return { ok: true, value: release(2) }; });
    serve({ listHierarchyReleases: () => releases, publishHierarchy: publish });
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Releases' }));
    const dialog = await screen.findByRole('dialog', { name: 'Releases of Product tree' });
    expect(await within(dialog).findByRole('cell', { name: '1' })).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('listHierarchyReleases', { modelCode: 'pim', hierarchyCode: 'ProductTree' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }));
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: ' Q4 ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish release' }));
    expect(publish).toHaveBeenCalledWith({ modelCode: 'pim', hierarchyCode: 'ProductTree', note: 'Q4' });
    expect(await within(dialog).findByText('Release 2 published · 42 nodes')).toBeVisible();
    expect(await within(dialog).findByRole('cell', { name: '2' })).toBeVisible();
  });

  it('shows no admin controls to non-administrators', () => {
    setup(false);
    expect(screen.getByRole('link', { name: 'Product tree' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add hierarchy' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit Product tree' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Releases' })).toBeNull();
  });
});
