import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyNode, HierarchyParent } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { HierarchyView } from './HierarchyView';
import { hierarchyCatalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

const node = (level: number, code: string, x: Partial<HierarchyNode> = {}): HierarchyNode => ({
  level, modelCode: 'pim', entityCode: level === 0 ? 'Product' : 'Category', code, name: `Name ${code}`, hasChildren: level > 0, ...x,
});
type Page = { nodes: HierarchyNode[]; nextCursor: string | null; hasNone: boolean };
/** Children by parent key ('top', 'none' or level:code), then by cursor ('' for the first page). */
function serveTree(pages: Record<string, Record<string, Page>>) {
  const children = vi.fn((input: { parent: HierarchyParent; after?: string }) => {
    const key = input.parent === null ? 'top' : input.parent === 'none' ? 'none' : `${input.parent.level}:${input.parent.code}`;
    return pages[key]?.[input.after ?? ''] ?? { nodes: [], nextCursor: null, hasNone: false };
  });
  mdmMock.mockImplementation((async (name: string, input: never) => {
    if (name === 'getHierarchyChildren') return children(input);
    throw new Error(`unexpected ${name}`);
  }) as never);
  return children;
}
const page = (nodes: HierarchyNode[], nextCursor: string | null = null, hasNone = false): Page => ({ nodes, nextCursor, hasNone });
const setup = (hierarchyCode = 'ProductTree') => render(<HierarchyView catalog={hierarchyCatalogFixture()} modelCode="pim" hierarchyCode={hierarchyCode} />);
const label = (e: HTMLElement) => document.getElementById(e.getAttribute('aria-labelledby')!)!.textContent;
const item = (name: string) => screen.getByRole('treeitem', { name });

describe('HierarchyView', () => {
  beforeEach(() => {
    mdmMock.mockReset();
    window.location.hash = '';
  });

  it('loads the top nodes, and (none) only when it has members', async () => {
    const children = serveTree({ top: { '': page([node(1, 'Food'), node(1, 'Toys')], null, true) } });
    const { container } = setup();
    expect(await screen.findByRole('treeitem', { name: 'Name Food' })).toBeVisible();
    expect(screen.getByRole('tree', { name: 'Product tree' })).toBeVisible();
    expect(children).toHaveBeenCalledWith({ modelCode: 'pim', hierarchyCode: 'ProductTree', parent: null, pageSize: 100 });
    expect(screen.getAllByRole('treeitem').map(label)).toEqual(['Name Food', 'Name Toys', '(none)']);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('leaves out (none) when it has no members', async () => {
    serveTree({ top: { '': page([node(1, 'Food')]) } });
    setup();
    await screen.findByRole('treeitem', { name: 'Name Food' });
    expect(screen.queryByRole('treeitem', { name: '(none)' })).toBeNull();
  });

  it('expanding a node loads its children with the node as parent', async () => {
    const children = serveTree({ top: { '': page([node(1, 'Food')], null, true) }, '1:Food': { '': page([node(0, 'Apple')]) },
      none: { '': page([node(0, 'Orphan')]) } });
    const { container } = setup();
    const food = await screen.findByRole('treeitem', { name: 'Name Food' });
    expect(food).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(within(food).getByTestId('toggle'));
    expect(await screen.findByRole('treeitem', { name: 'Name Apple' })).toBeVisible();
    expect(food).toHaveAttribute('aria-expanded', 'true');
    expect(children).toHaveBeenCalledWith({ modelCode: 'pim', hierarchyCode: 'ProductTree', parent: { level: 1, code: 'Food' }, pageSize: 100 });
    // a leaf member has no toggle and no aria-expanded
    expect(item('Name Apple')).not.toHaveAttribute('aria-expanded');
    fireEvent.keyDown(item('(none)'), { key: 'ArrowRight' });
    expect(await screen.findByRole('treeitem', { name: 'Name Orphan' })).toBeVisible();
    expect(children).toHaveBeenCalledWith(expect.objectContaining({ parent: 'none' }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('Show more passes nextCursor and appends without repeats', async () => {
    const first = Array.from({ length: 100 }, (_, i) => node(0, `P${String(i).padStart(3, '0')}`));
    const second = Array.from({ length: 30 }, (_, i) => node(0, `P${String(i + 100).padStart(3, '0')}`));
    const children = serveTree({ top: { '': page([node(1, 'Food')]) }, '1:Food': { '': page(first, 'c100'), c100: page(second) } });
    setup();
    fireEvent.keyDown(await screen.findByRole('treeitem', { name: 'Name Food' }), { key: 'ArrowRight' });
    const more = await screen.findByRole('treeitem', { name: 'Show more' });
    fireEvent.click(more);
    await screen.findByRole('treeitem', { name: 'Name P129' });
    expect(children).toHaveBeenLastCalledWith({ modelCode: 'pim', hierarchyCode: 'ProductTree', parent: { level: 1, code: 'Food' }, pageSize: 100, after: 'c100' });
    const group = within(item('Name Food')).getByRole('group');
    const codes = within(group).getAllByRole('treeitem').map((e) => e.textContent);
    expect(codes).toHaveLength(130);
    expect(new Set(codes).size).toBe(130);
    expect(screen.queryByRole('treeitem', { name: 'Show more' })).toBeNull();
  });

  it('clicking a node opens that member in its own model and entity', async () => {
    serveTree({ top: { '': page([node(1, 'Food'), node(1, 'EMEA', { modelCode: 'crm', entityCode: 'Region', hasChildren: false })]) } });
    setup();
    fireEvent.click(await screen.findByText('Name EMEA'));
    expect(window.location.hash).toBe('#/m/crm/e/Region/c/EMEA');
    fireEvent.keyDown(item('Name Food'), { key: 'Enter' });
    expect(window.location.hash).toBe('#/m/pim/e/Category/c/Food');
  });

  it('moves focus with the arrow keys and collapses with ArrowLeft', async () => {
    serveTree({ top: { '': page([node(1, 'Food'), node(1, 'Toys')]) }, '1:Food': { '': page([node(0, 'Apple')]) } });
    setup();
    const food = await screen.findByRole('treeitem', { name: 'Name Food' });
    expect(food).toHaveAttribute('tabindex', '0');
    expect(item('Name Toys')).toHaveAttribute('tabindex', '-1');
    food.focus();
    fireEvent.keyDown(food, { key: 'ArrowDown' });
    expect(item('Name Toys')).toHaveFocus();
    fireEvent.keyDown(item('Name Toys'), { key: 'ArrowUp' });
    expect(food).toHaveFocus();
    fireEvent.keyDown(food, { key: 'ArrowRight' });
    await screen.findByRole('treeitem', { name: 'Name Apple' });
    fireEvent.keyDown(food, { key: 'ArrowRight' });
    expect(item('Name Apple')).toHaveFocus();
    fireEvent.keyDown(item('Name Apple'), { key: 'ArrowLeft' });
    expect(food).toHaveFocus();
    fireEvent.keyDown(food, { key: 'ArrowLeft' });
    expect(food).toHaveAttribute('aria-expanded', 'false');
    fireEvent.keyDown(food, { key: 'End' });
    expect(item('Name Toys')).toHaveFocus();
  });

  it('exports the whole hierarchy from readHierarchy pages', async () => {
    serveTree({ top: { '': page([node(1, 'Food')]) } });
    const read = vi.fn((input: { after?: string }) => (input.after
      ? { rows: [{ level: 0, modelCode: 'pim', entityCode: 'Product', code: 'Apple', name: 'Apple', parentLevel: 1, parentCode: 'Food' }], nextCursor: null }
      : { rows: [{ level: 1, modelCode: 'pim', entityCode: 'Category', code: 'Food', name: 'Food', parentLevel: null, parentCode: null }], nextCursor: 'r1' }));
    const base = mdmMock.getMockImplementation()!;
    mdmMock.mockImplementation(((name: string, input: never) => (name === 'readHierarchy' ? Promise.resolve(read(input)) : base(name as never, input))) as never);
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    setup();
    await screen.findByRole('treeitem', { name: 'Name Food' });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(screen.getByRole('button', { name: 'CSV', hidden: true }));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(1));
    expect(read).toHaveBeenNthCalledWith(1, { modelCode: 'pim', hierarchyCode: 'ProductTree', pageSize: 500 });
    expect(read).toHaveBeenNthCalledWith(2, { modelCode: 'pim', hierarchyCode: 'ProductTree', pageSize: 500, after: 'r1' });
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect((await blob.text()).split('\r\n')[0]).toBe('Level,Entity,Code,Name,Parent level,Parent code');
  });

  it('says so when the hierarchy is not in the catalog', () => {
    setup('Nope');
    expect(screen.getByText(/No hierarchy “Nope”/)).toBeVisible();
  });
});
