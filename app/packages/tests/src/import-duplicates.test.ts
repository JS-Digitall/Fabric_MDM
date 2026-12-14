import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ImportPreviewRow } from '@rayfin-app/shared';

const loadPool = vi.fn();
vi.mock('../../functions/src/mdm/duplicate-functions.js', () => ({
  loadPool: (...a: unknown[]) => loadPool(...a),
  keyTypes: () => ({ name: 'text' }),
  visibleRules: () => [{ id: 'r', name: 'Same name', fields: [{ field: 'name', method: 'exact' }] }],
}));
const { flagDuplicates } = await import('../../functions/src/mdm/import-functions.js');

const c = { meta: { modelCode: 'm', code: 'e' } } as never;
const mk = (n: number) => new Map(Array.from({ length: n }, (_, i) => [
  { code: `N${i}`, action: 'create', baseVersion: null, changes: [] } as ImportPreviewRow,
  { code: `N${i}`, name: 'Acme', values: {} },
] as const));
const pool = [{ code: 'A', name: 'acme', status: 'active', values: {} }];

describe('flagDuplicates', () => {
  beforeEach(() => loadPool.mockReset());

  test('rows past the time budget are marked unchecked', async () => {
    loadPool.mockResolvedValue({ rows: pool, truncated: false });
    const rows = mk(2);
    await flagDuplicates(c, rows, -1);
    for (const r of rows.keys()) expect(r).toMatchObject({ duplicatesUnchecked: true });
  });

  test('rows are marked unchecked when the pool was truncated', async () => {
    loadPool.mockResolvedValue({ rows: pool, truncated: true });
    const rows = mk(2);
    await flagDuplicates(c, rows);
    for (const r of rows.keys()) expect(r).toMatchObject({ duplicatesUnchecked: true, duplicates: ['A'] });
  });

  test('chunks the prefilter by 100 and de-duplicates the merged pool', async () => {
    loadPool.mockResolvedValue({ rows: pool, truncated: false });
    const rows = mk(150);
    await flagDuplicates(c, rows);
    expect(loadPool).toHaveBeenCalledTimes(2);
    for (const r of rows.keys()) expect(r).toMatchObject({ duplicates: ['A'] });
    expect(rows.keys().next().value).not.toHaveProperty('duplicatesUnchecked');
  });
});
