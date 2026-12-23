// The load test's steps, shared by the Fabric run (fabric/load.fabric.test.ts, 100k members) and the small local run (load.int.test.ts).
import type { MemberQuery, Result, RuleDefinition } from '@rayfin-app/shared';
import type { FabricClient } from './fabric/client.js';

export type LoadClient = Pick<FabricClient, 'functions'>;
/** `count`: members, nodes or releases the step handled. */
export interface LoadRow { step: string; p50: number; p95: number; count?: number }
export interface LoadOptions {
  modelCode: string; members: number; runs: number;
  /** A second account that may be granted read access to region R1. */
  scoped?: { email: string; signIn: () => Promise<LoadClient> };
}

const ok = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.errors)}`);
  return r.value;
};
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.ceil((p / 100) * xs.length) - 1]!;

/** Ten active regions and `members` items, every tenth of them a draft. */
export async function seedLoad(c: LoadClient, o: LoadOptions): Promise<void> {
  const m = o.modelCode;
  const item = { modelCode: m, entityCode: 'item' };
  const col = (code: string, dataType: 'text' | 'int' | 'decimal' | 'date' | 'reference', extra = {}) =>
    ({ code, name: code, dataType, length: dataType === 'text' ? 50 : null, mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...extra });
  const load = async (entityCode: string, rows: object[]) => {
    const r = ok(await c.functions.importMembers.invoke({ input: { modelCode: m, entityCode, rows: rows as never } }));
    const bad = r.rows.find((x) => !x.ok);
    if (bad) throw new Error(`import refused: ${JSON.stringify(bad)}`);
  };
  ok(await c.functions.createModel.invoke({ input: { code: m, name: 'Load test' } }));
  ok(await c.functions.createEntity.invoke({ input: { modelCode: m, code: 'region', name: 'Region', isReference: true } }));
  ok(await c.functions.createEntity.invoke({ input: { modelCode: m, code: 'item', name: 'Item', isReference: false } }));
  const attrs = [
    col('label', 'text'), col('qty', 'int'), col('price', 'decimal', { length: null, precision: 18, scale: 2 }), col('since', 'date'),
    col('region', 'reference', { reference: { modelCode: m, entityCode: 'region' } }),
  ];
  for (const attribute of attrs) ok(await c.functions.addAttribute.invoke({ input: { ...item, attribute } }));
  // Active, because a release holds active members only.
  await load('region', Array.from({ length: 10 }, (_, r) => ({ code: `R${r}`, name: `Region ${r}`, values: {}, expectedVersion: null, status: 'active' })));
  for (let i = 0; i < o.members; i += 500) {
    await load('item', Array.from({ length: Math.min(500, o.members - i) }, (_, j) => {
      const n = i + j;
      return { code: `M${String(n).padStart(7, '0')}`, name: `Member ${n}`, expectedVersion: null, status: n % 10 === 0 ? 'draft' : 'active',
        values: { label: `label ${n}`, qty: n % 997, price: `${n % 10000}.50`, since: '2026-01-15', region: `R${Math.floor(n / 10) % 10}` } };
    }));
  }
}

/** Fills `rows` while it runs, so a caller can print them after a failure. */
export async function measureLoad(c: LoadClient, o: LoadOptions, rows: LoadRow[]): Promise<void> {
  const m = o.modelCode;
  const item = { modelCode: m, entityCode: 'item' };
  const tree = { modelCode: m, hierarchyCode: 'tree' };
  const measure = async (step: string, runs: number, fn: () => Promise<number | void>) => {
    const ms: number[] = [];
    let count: number | void = undefined;
    for (let i = 0; i < runs; i++) {
      const t = performance.now();
      count = await fn();
      ms.push(performance.now() - t);
    }
    rows.push({ step, p50: Math.round(pct(ms, 50)), p95: Math.round(pct(ms, 95)), ...(typeof count === 'number' ? { count } : {}) });
  };
  const q = (extra: Partial<MemberQuery> = {}): MemberQuery => ({ ...item, filters: [], orderBy: [{ field: 'code', dir: 'asc' }], pageSize: 50, ...extra });
  const query = (step: string, extra?: Partial<MemberQuery>, by = c) =>
    measure(step, o.runs, async () => { await by.functions.queryMembers.invoke({ input: q(extra) }); });

  await query('first page');
  await query('search "M00047" (prefix)', { search: 'M00047' });
  await query('search "*4711" (anywhere)', { search: '*4711' });
  await query('status filter', { filters: [{ field: 'status', op: 'eq', value: 'draft' }] });
  if (o.scoped) {
    ok(await c.functions.setScopeAttrs.invoke({ input: { ...item, scopeAttrs: ['region', null, null] } }));
    ok(await c.functions.grantAccess.invoke({ input: { userEmail: o.scoped.email, role: 'readonly', modelCode: m, entityCode: null, scopes: ['R1', null, null] } }));
    await query('scoped first page', {}, await o.scoped.signIn());
  }

  // previewImport with duplicate rules saved, so the prefilter path runs.
  const incoming = Array.from({ length: 500 }, (_, j) => ({ code: `P${j}`, name: `Member ${j}`, values: { label: `label ${j}`, qty: j, price: '1.00', since: '2026-01-15', region: 'R1' } }));
  const preview = async () => { ok(await c.functions.previewImport.invoke({ input: { ...item, rows: incoming } })); };
  ok(await c.functions.saveDuplicateRule.invoke({ input: { ...item, name: 'exact label', fields: [{ field: 'label', method: 'exact' }] } }));
  await measure('previewImport 500 rows (exact rule)', o.runs, preview);
  ok(await c.functions.saveDuplicateRule.invoke({ input: { ...item, name: 'similar name', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.85 }] } }));
  await measure('previewImport 500 rows (exact + similar-name rules)', o.runs, preview);

  // A pattern costs the most per member; every label matches, so the commit below is allowed.
  const definition: RuleDefinition = { when: null, then: [{ kind: 'pattern', field: 'label', pattern: '^label \\d+$' }], else: [], severity: 'warning' };
  ok(await c.functions.saveBusinessRule.invoke({ input: { ...item, name: 'label pattern', priority: 10, enabled: true, definition } }));
  await measure('validate all', 1, async () => {
    let checked = 0;
    let next: { after?: string; startedAt?: string } = {};
    for (;;) {
      const r = ok(await c.functions.validateMembers.invoke({ input: { ...item, ...next } }));
      if (r.warnings + r.errors > 0) throw new Error(`validate all found ${r.warnings + r.errors} issues`);
      checked += r.checked;
      if (r.nextCursor === null) return checked;
      next = { after: r.nextCursor, startedAt: r.startedAt };
    }
  });

  ok(await c.functions.saveHierarchy.invoke({ input: { modelCode: m, code: 'tree', name: 'Tree', leaf: item, steps: [{ attributeCode: 'region' }] } }));
  const top = (await c.functions.getHierarchyChildren.invoke({ input: { ...tree, parent: null, pageSize: 50 } })).nodes.find((n) => n.code === 'R1')!;
  await measure('expand hierarchy node', o.runs, async () =>
    (await c.functions.getHierarchyChildren.invoke({ input: { ...tree, parent: { level: top.level, code: top.code }, pageSize: 50 } })).nodes.length);
  await measure('full hierarchy export', 1, async () => {
    let nodes = 0;
    let after: string | undefined;
    do {
      const r = await c.functions.readHierarchy.invoke({ input: { ...tree, pageSize: 500, ...(after ? { after } : {}) } });
      nodes += r.rows.length;
      after = r.nextCursor ?? undefined;
    } while (after);
    return nodes;
  });

  await measure('publish entity', 1, async () => ok(await c.functions.publishEntity.invoke({ input: item })).memberCount);
  ok(await c.functions.lockModel.invoke({ input: { modelCode: m } }));
  await measure('commit', 1, async () => ok(await c.functions.commitModel.invoke({ input: { modelCode: m } })).releases.length);
}
