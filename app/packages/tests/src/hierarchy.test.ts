import { describe, expect, test } from 'vitest';
import type { AttributeDto } from '@rayfin-app/shared';
import type { EntityMeta } from '../../functions/src/mdm/catalog.js';
import { buildTree, pageOf, resolveLevels, type Level, type LevelRow } from '../../functions/src/mdm/hierarchy.js';

const attr = (code: string, ref: string | null): AttributeDto => ({
  code, name: code, dataType: ref ? 'reference' : 'text', reference: ref ? { modelCode: 'm', entityCode: ref } : null,
}) as AttributeDto;
const meta = (code: string, attributes: AttributeDto[], retired: AttributeDto[] = []) =>
  ({ code, modelCode: 'm', attributes, retiredAttributes: retired }) as unknown as EntityMeta;
const metas = [
  meta('Product', [attr('category', 'Category'), attr('note', null)], [attr('old', 'Category')]),
  meta('Category', [attr('parent', 'Category'), attr('group', 'Group')]),
  meta('Group', []),
  meta('Customer', [attr('country', 'Country')]),
  meta('Country', [attr('region', 'Region')]),
  meta('Region', []),
];
const lookup = (m: string, e: string) => metas.find((x) => x.modelCode === m && x.code === e);
const resolve = (leaf: string, ...steps: string[]) =>
  resolveLevels({ leaf: { modelCode: 'm', entityCode: leaf }, steps: steps.map((attributeCode) => ({ attributeCode })) }, lookup);

describe('resolveLevels', () => {
  test('chains reference steps into levels', () => {
    expect(resolve('Product', 'category')).toMatchObject({ levels: [{ entityCode: 'Product', up: 'category' }, { entityCode: 'Category', up: null }] });
    expect((resolve('Customer', 'country', 'region') as { levels: Level[] }).levels.map((l) => l.entityCode)).toEqual(['Customer', 'Country', 'Region']);
  });
  test('a last recursive step adds no level but sets self on the top', () => {
    const r = resolve('Product', 'category', 'parent') as { levels: Level[] };
    expect(r.levels).toHaveLength(2);
    expect(r.levels[1]).toMatchObject({ entityCode: 'Category', self: 'parent', up: null });
  });
  test.each([
    ['no steps', ['Product']], ['ten steps', ['Product', ...Array(10).fill('category')]],
    ['unknown attribute', ['Product', 'nope']], ['not a reference', ['Product', 'note']], ['retired', ['Product', 'old']],
    ['wrong entity', ['Product', 'category', 'country']], ['recursive not last', ['Product', 'category', 'parent', 'group']],
    ['two recursive', ['Product', 'category', 'parent', 'parent']],
  ] as [string, string[]][])('refuses %s', (_n, [leaf, ...steps]) => {
    const r = resolve(leaf, ...steps);
    expect('errors' in r && r.errors.length).toBe(1);
  });
  test('refuses a malformed definition', () => {
    expect('errors' in resolveLevels({ leaf: 1 }, lookup)).toBe(true);
  });
  test('detects a recursive step by codes when lookup returns a fresh object each call', () => {
    const fresh = (mc: string, e: string) => {
      const x = metas.find((y) => y.modelCode.toLowerCase() === mc.toLowerCase() && y.code.toLowerCase() === e.toLowerCase());
      return x && { ...x, code: x.code.toUpperCase() };
    };
    const r = resolveLevels({ leaf: { modelCode: 'm', entityCode: 'Product' }, steps: [{ attributeCode: 'category' }, { attributeCode: 'parent' }] }, fresh);
    expect(r).toMatchObject({ levels: [{ entityCode: 'PRODUCT', up: 'category' }, { entityCode: 'CATEGORY', up: null, self: 'parent' }] });
  });
});

const lv = (entityCode: string, up: string | null = null, self: string | null = null): Level => ({ modelCode: 'm', entityCode, up, self });
const r = (code: string, up: string | null = null, self: string | null = null): LevelRow => ({ code, name: `n${code}`, up, self });
const codes = (ns: { code: string }[]) => ns.map((n) => n.code);

describe('buildTree', () => {
  const levels = [lv('Product', 'category'), lv('Category')];
  test('top is the categories; orphans sit under (none)', () => {
    const t = buildTree(levels, [[r('p1', 'b'), r('p2', null), r('p3', 'gone')], [r('b'), r('a')]]);
    expect(codes(t.children(null))).toEqual(['a', 'b']);
    expect(t.children(null).map((n) => n.hasChildren)).toEqual([false, true]);
    expect(t.hasNone()).toBe(true);
    expect(codes(t.children('none'))).toEqual(['p2', 'p3']);
    expect(t.children({ level: 1, code: 'b' })).toEqual([expect.objectContaining({ code: 'p1', level: 0, entityCode: 'Product', hasChildren: false })]);
  });
  test('no (none) when nothing is orphaned', () => {
    expect(buildTree(levels, [[r('p1', 'a')], [r('a')]]).hasNone()).toBe(false);
  });
  test('rows carry parents, ordered level desc then code', () => {
    const t = buildTree(levels, [[r('p1', 'b'), r('p2')], [r('b'), r('a')]]);
    expect(t.rows().map((x) => [x.level, x.code, x.parentLevel, x.parentCode])).toEqual([
      [1, 'a', null, null], [1, 'b', null, null], [0, 'p1', 1, 'b'], [0, 'p2', null, null],
    ]);
  });

  const rec = [lv('Product', 'category'), lv('Category', null, 'parent')];
  test('recursive top: roots, mixed children, loops under (none)', () => {
    const t = buildTree(rec, [[r('p1', 'root'), r('p2', 'A')], [r('root'), r('sub', null, 'root'), r('A', null, 'B'), r('B', null, 'A'), r('C', null, 'A')]]);
    expect(codes(t.children(null))).toEqual(['root']);
    expect(t.children({ level: 1, code: 'root' }).map((n) => [n.level, n.code])).toEqual([[1, 'sub'], [0, 'p1']]);
    expect(codes(t.children('none')).sort()).toEqual(['A', 'B', 'C']);
    const rows = t.rows();
    for (const c of ['A', 'B', 'C']) expect(rows.find((x) => x.code === c)).toMatchObject({ parentCode: null, parentLevel: null });
    expect(rows.find((x) => x.code === 'p2')).toMatchObject({ parentLevel: 1, parentCode: 'A' });
    expect(new Set(rows.map((x) => `${x.level}:${x.code}`)).size).toBe(rows.length);
    expect(rows).toHaveLength(7);
  });
  test('recursive top: a member whose parent is invisible (scope, retired, missing) sits under (none) and keeps its subtree', () => {
    // 'gone' is not loaded: out of scope or retired. HEAD -> gone, E1 -> HEAD, E2 -> E1.
    const t = buildTree(rec, [[r('p1', 'E2')], [r('HEAD', null, 'gone'), r('E1', null, 'HEAD'), r('E2', null, 'E1'), r('R')]]);
    expect(codes(t.children(null))).toEqual(['R']);
    expect(codes(t.children('none'))).toEqual(['HEAD']);
    expect(codes(t.children({ level: 1, code: 'HEAD' }))).toEqual(['E1']);
    expect(codes(t.children({ level: 1, code: 'E1' }))).toEqual(['E2']);
    expect(codes(t.children({ level: 1, code: 'E2' }))).toEqual(['p1']);
    const rows = t.rows();
    expect(rows.find((x) => x.code === 'HEAD')).toMatchObject({ parentLevel: null, parentCode: null });
    expect(rows.find((x) => x.code === 'E2')).toMatchObject({ parentLevel: 1, parentCode: 'E1' });
    expect(JSON.stringify(rows)).not.toContain('gone');
    expect(rows).toHaveLength(5);
  });
  test('recursive top: a hidden recursive attribute puts the member under (none), not on top; its subtree stays', () => {
    const t = buildTree(rec, [[], [{ ...r('H'), selfHidden: true }, r('K', null, 'H'), r('R')]]);
    expect(codes(t.children(null))).toEqual(['R']);
    expect(codes(t.children('none'))).toEqual(['H']);
    expect(codes(t.children({ level: 1, code: 'H' }))).toEqual(['K']);
  });
  test('recursive top: a subtree below an invisible parent still has the depth cap and loops', () => {
    const cats = Array.from({ length: 101 }, (_, i) => r(`c${i}`, null, i === 0 ? 'gone' : `c${i - 1}`));
    const t = buildTree(rec, [[], [...cats, r('L1', null, 'L2'), r('L2', null, 'L1')]]);
    expect(codes(t.children('none'))).toEqual(['L1', 'L2', 'c0', 'c100']);
    expect(t.rows()).toHaveLength(103);
  });
  test('depth 100 stays in the tree, the 101st goes under (none)', () => {
    const cats = Array.from({ length: 101 }, (_, i) => r(`c${i}`, null, i === 0 ? null : `c${i - 1}`));
    const t = buildTree(rec, [[], cats]);
    expect(codes(t.children('none'))).toEqual(['c100']);
    expect(t.rows().find((x) => x.code === 'c99')).toMatchObject({ parentCode: 'c98' });
    expect(t.rows().find((x) => x.code === 'c100')).toMatchObject({ parentCode: null });
  });
});

describe('pageOf', () => {
  const items = Array.from({ length: 1200 }, (_, i) => ({ level: 0, code: `c${String(i).padStart(4, '0')}` }));
  test('pages without repeats or gaps', () => {
    const seen: string[] = [];
    const sizes: number[] = [];
    let after: string | undefined;
    do {
      const p = pageOf(items, 500, after);
      sizes.push(p.items.length); seen.push(...codes(p.items)); after = p.nextCursor ?? undefined;
    } while (after);
    expect(sizes).toEqual([500, 500, 200]);
    expect(seen).toEqual(codes(items));
  });
  test('clamps pageSize and refuses a tampered cursor', () => {
    expect(pageOf(items, 9999).items).toHaveLength(500);
    expect(pageOf(items, 0).items).toHaveLength(1);
    expect(() => pageOf(items, 10, 'not-a-cursor!')).toThrow();
  });
});
