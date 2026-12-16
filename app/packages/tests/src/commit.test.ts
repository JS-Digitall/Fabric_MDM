import { describe, expect, test } from 'vitest';
import { commitErrors, type CommitFacts } from '../../functions/src/mdm/commit.js';

const entity = (code: string, x: Partial<CommitFacts['entities'][number]> = {}) =>
  ({ code, warnings: 0, notValidated: 0, hasRules: false, members: 0, stale: false, ...x });
const facts = (x: Partial<CommitFacts> = {}): CommitFacts => ({ locked: true, entities: [], hierarchies: [], entityTablesHeldBy: [], ...x });
const shown = (f: CommitFacts) => commitErrors(f).map((e) => [e.field, e.code, e.message]);

describe('commitErrors', () => {
  test('a clean locked model has none', () => {
    expect(commitErrors(facts({ entities: [entity('A', { members: 3 })], hierarchies: [{ code: 'H', sensitive: null, tableHeldBy: null }],
      entityTablesHeldBy: [{ code: 'A', heldBy: null }] }))).toEqual([]);
  });

  test('unlocked: only the lock error', () => {
    expect(shown(facts({ locked: false, entities: [entity('A', { warnings: 2, members: 2 })] })))
      .toEqual([['modelCode', 'invalid', 'Lock the model before committing']]);
  });

  test('warnings block an entity without rules too', () => {
    expect(shown(facts({ entities: [entity('A', { warnings: 2, members: 5 })] }))).toEqual([['A', 'invalid', 'A: 2 members with warnings']]);
  });

  test('a ruled entity without members passes even when stale', () => {
    expect(commitErrors(facts({ entities: [entity('A', { hasRules: true, stale: true })] }))).toEqual([]);
  });

  test('a ruled entity with members: not validated and stale are two errors; without rules neither counts', () => {
    expect(shown(facts({ entities: [entity('A', { hasRules: true, members: 4, notValidated: 3, stale: true }), entity('B', { members: 4, notValidated: 4, stale: true })] })))
      .toEqual([['A', 'invalid', 'A: 3 members not validated'], ['A', 'invalid', 'A: rules changed since the last validate all']]);
  });

  test('a sensitive hierarchy and held table names', () => {
    expect(shown(facts({
      hierarchies: [{ code: 'H', sensitive: 'Product.secret', tableHeldBy: null }, { code: 'G', sensitive: null, tableHeldBy: 'x.G' }],
      entityTablesHeldBy: [{ code: 'A', heldBy: 'hierarchy m.A' }],
    }))).toEqual([
      ['A', 'conflict', 'A: its publication table already holds releases of hierarchy m.A'],
      ['H', 'invalid', 'H: attribute Product.secret is sensitive, so the hierarchy cannot be published'],
      ['G', 'conflict', 'G: its publication table already holds releases of x.G'],
    ]);
  });

  test('every error at once', () => {
    const e = commitErrors(facts({
      entities: [entity('A', { warnings: 1, members: 1 }), entity('B', { hasRules: true, members: 2, notValidated: 2 })],
      hierarchies: [{ code: 'H', sensitive: 'A.s', tableHeldBy: 'y.H' }], entityTablesHeldBy: [{ code: 'B', heldBy: 'z.B' }],
    }));
    expect(e.map((x) => x.field)).toEqual(['A', 'B', 'B', 'H', 'H']);
    expect(e.find((x) => x.field === 'A')?.params).toEqual({ entity: 'A', n: 1 });
  });
});
