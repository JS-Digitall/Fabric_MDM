import { beforeAll, describe, expect, test } from 'vitest';
import type { MemberValue, Result } from '@rayfin-app/shared';
import { exportConfig, importConfig, type Fns } from '../../../ops/src/runner.js';
import { fabricEnabled, lakehouseTables, signInFabric, type FabricClient } from './client.js';

// The phase 5 exit check: the core flows through the deployed app, signed in via Entra (single user).
const ok = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.errors)}`);
  return r.value;
};
const PRICE = '1234567890123456789012345678.0123456789';

describe.skipIf(!fabricEnabled)('Fabric dev deployment', () => {
  let c: FabricClient;
  let me: string;
  const m = `F${Date.now().toString(36)}`.toUpperCase();
  const item = { modelCode: m, entityCode: 'Item' };
  const text = (code: string, length: number) => ({ code, name: code, dataType: 'text' as const, length, mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null });
  const values = (color: string, extra: Record<string, MemberValue> = {}) => ({ color, price: PRICE, qty: 3, since: '2026-12-09', active: true, group: 'G1', ...extra });

  beforeAll(async () => {
    c = await signInFabric();
  });

  test('sign-in works and I am the bootstrap administrator', async () => {
    const cat = await c.functions.getCatalog.invoke({ input: {} });
    me = cat.caller.email;
    expect(cat.caller.assignments.some((a) => a.role === 'administrator' && a.modelCode === null)).toBe(true);
    expect(cat.caller.canCreateModels).toBe(true);
  });

  test('create a model with every data type', async () => {
    ok(await c.functions.createModel.invoke({ input: { code: m, name: 'Fabric check' } }));
    ok(await c.functions.createEntity.invoke({ input: { modelCode: m, code: 'Group', name: 'Group', isReference: true } }));
    ok(await c.functions.createEntity.invoke({ input: { modelCode: m, code: 'Item', name: 'Item', isReference: false } }));
    const attrs = [
      text('color', 50),
      { ...text('price', 0), dataType: 'decimal' as const, length: null, precision: 38, scale: 10 },
      { ...text('qty', 0), dataType: 'int' as const, length: null },
      { ...text('since', 0), dataType: 'date' as const, length: null },
      { ...text('active', 0), dataType: 'bool' as const, length: null },
      { ...text('group', 0), dataType: 'reference' as const, length: null, reference: { modelCode: m, entityCode: 'Group' } },
    ];
    for (const attribute of attrs) ok(await c.functions.addAttribute.invoke({ input: { ...item, attribute } }));
    ok(await c.functions.createMember.invoke({ input: { modelCode: m, entityCode: 'Group', code: 'G1', name: 'Group 1', values: {} } }));
  });

  test('members round-trip exactly and validate', async () => {
    ok(await c.functions.createMember.invoke({ input: { ...item, code: 'I1', name: 'One', values: values('red') } }));
    const row = await c.functions.getMember.invoke({ input: { ...item, code: 'I1' } });
    expect(row?.values).toMatchObject({ color: 'red', price: PRICE, qty: 3, since: '2026-12-09', active: true, group: 'G1' });
    const bad = await c.functions.createMember.invoke({ input: { ...item, code: 'I9', values: values('x'.repeat(51)) } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors).toContainEqual(expect.objectContaining({ field: 'color', code: 'tooLong' }));
  });

  test('optimistic concurrency and history', async () => {
    const stale = await c.functions.updateMember.invoke({ input: { ...item, code: 'I1', expectedVersion: 7, values: { qty: 4 } } });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.errors.map((e) => e.code)).toContain('conflict');
    expect(ok(await c.functions.updateMember.invoke({ input: { ...item, code: 'I1', expectedVersion: 1, values: { qty: 4 } } })).version).toBe(2);
    expect(await c.functions.getMemberHistory.invoke({ input: { ...item, code: 'I1' } })).toHaveLength(2);
  });

  test('query with filter, sort and cursor paging', async () => {
    ok(await c.functions.createMember.invoke({ input: { ...item, code: 'I2', values: values('red') } }));
    ok(await c.functions.createMember.invoke({ input: { ...item, code: 'I3', values: values('red') } }));
    const q = { ...item, filters: [{ field: 'color', op: 'eq' as const, value: 'red' }], orderBy: [{ field: 'code', dir: 'desc' as const }], pageSize: 2 };
    const p1 = await c.functions.queryMembers.invoke({ input: q });
    expect(p1.rows.map((r) => r.code)).toEqual(['I3', 'I2']);
    const p2 = await c.functions.queryMembers.invoke({ input: { ...q, after: p1.nextCursor! } });
    expect(p2.rows.map((r) => r.code)).toEqual(['I1']);
    expect(p2.nextCursor).toBeNull();
  });

  test('batch update', async () => {
    const rows = ok(await c.functions.updateMembers.invoke({ input: { ...item, rows: [
      { code: 'I2', expectedVersion: 1, values: { qty: 20 } },
      { code: 'I3', expectedVersion: 1, values: { qty: 30 } },
    ] } }));
    expect(rows.map((r) => r.ok)).toEqual([true, true]);
  });

  test('approval mode: no self-approval, withdraw works', async () => {
    ok(await c.functions.setEditMode.invoke({ input: { ...item, editMode: 'approval' } }));
    try {
      const cr = ok(await c.functions.submitChangeRequest.invoke({ input: { ...item, code: 'I2', kind: 'update', baseVersion: 2, values: { qty: 21 } } }));
      // Refusals are UserThrownError, so Fabric keeps the message; withdrawing at the same revision proves the self-approval changed nothing.
      await expect(c.functions.decideChangeRequest.invoke({ input: { id: cr.id, expectedRevision: cr.revision, decision: 'approve' } })).rejects.toThrow(/forbidden/i);
      expect(ok(await c.functions.withdrawChangeRequest.invoke({ input: { id: cr.id, expectedRevision: cr.revision } })).state).toBe('withdrawn');
    } finally {
      ok(await c.functions.setEditMode.invoke({ input: { ...item, editMode: 'direct' } }));
    }
  });

  test('rollback to version 1', async () => {
    const r = ok(await c.functions.rollbackMember.invoke({ input: { ...item, code: 'I1', toVersion: 1, expectedVersion: 2 } }));
    expect('applied' in r && r.applied.values.qty).toBe(3);
  });

  test('import preview and commit', async () => {
    const rows = [{ code: 'I4', values: values('blue') }, { code: 'I5', values: values('green') }];
    const preview = ok(await c.functions.previewImport.invoke({ input: { ...item, rows } }));
    expect(preview.map((r) => r.action)).toEqual(['create', 'create']);
    const res = ok(await c.functions.importMembers.invoke({ input: { ...item, rows: rows.map((r) => ({ ...r, expectedVersion: null })) } }));
    expect(res.rows.map((r) => r.ok)).toEqual([true, true]);
  });

  test('duplicate detection', async () => {
    ok(await c.functions.saveDuplicateRule.invoke({ input: { ...item, name: 'Same color', fields: [{ field: 'color', method: 'exact' }] } }));
    const d = await c.functions.findDuplicates.invoke({ input: { ...item, values: { color: 'BLUE' } } });
    expect(d.matches.map((x) => x.code)).toContain('I4');
  });

  test('access grants and the security log', async () => {
    const g = ok(await c.functions.grantAccess.invoke({ input: { userEmail: 'fabric-probe@example.com', role: 'readonly', modelCode: m, entityCode: null, scopes: [null, null, null] } }));
    expect((await c.functions.listAccess.invoke({ input: { modelCode: m, entityCode: null } })).map((a) => a.userEmail)).toContain('fabric-probe@example.com');
    ok(await c.functions.revokeAccess.invoke({ input: { id: g.id } }));
    const log = await c.functions.getSecurityLog.invoke({ input: { modelCode: m } });
    const mine = log.entries.filter((e) => e.byEmail === me).map((e) => e.action);
    expect(mine).toEqual(expect.arrayContaining(['grant', 'revoke']));
  });

  test('publish a release (B-26)', async () => {
    for (const code of ['I4', 'I5']) {
      const cur = await c.functions.getMember.invoke({ input: { ...item, code } });
      ok(await c.functions.setMemberStatus.invoke({ input: { ...item, code, expectedVersion: cur!.version, status: 'active' } }));
    }
    const r = ok(await c.functions.publishEntity.invoke({ input: { ...item, note: 'Fabric check' } }));
    expect(r).toMatchObject({ number: 1, memberCount: 2, publishedBy: me, table: `pub.${m}_Item` });
    expect((await c.functions.listReleases.invoke({ input: item })).map((x) => x.number)).toEqual([1]);
  });

  // The SQL database mirrors pub.* to OneLake; the mdm_pub schema shortcut (fabric:setup --shortcut) exposes it.
  test('the release table appears in the Lakehouse', async () => {
    const want = `${m}_Item`.toLowerCase();
    const deadline = Date.now() + 10 * 60_000;
    let seen: string[] = [];
    while (Date.now() < deadline) {
      seen = await lakehouseTables();
      if (seen.some((t) => t.toLowerCase().endsWith(want))) break;
      await new Promise((res) => setTimeout(res, 20_000));
    }
    expect(seen.map((t) => t.toLowerCase())).toContainEqual(expect.stringMatching(new RegExp(`mdm_pub.*${want}$`)));
  }, 12 * 60_000);

  // 1.3: widening a published attribute ALTERs the mirrored pub table; Fabric reseeds that table, so it must stay mirrored.
  test('widening a published attribute: the next release carries the longer value and stays in the Lakehouse', async () => {
    ok(await c.functions.updateAttribute.invoke({ input: { ...item, code: 'color', length: 200 } }));
    const cur = await c.functions.getMember.invoke({ input: { ...item, code: 'I4' } });
    ok(await c.functions.updateMember.invoke({ input: { ...item, code: 'I4', expectedVersion: cur!.version, values: { color: 'b'.repeat(120) } } }));
    expect(ok(await c.functions.publishEntity.invoke({ input: { ...item, note: 'After widening' } }))).toMatchObject({ number: 2, memberCount: 2 });
    const want = `${m}_Item`.toLowerCase();
    const deadline = Date.now() + 10 * 60_000;
    let seen: string[] = [];
    while (Date.now() < deadline) {
      seen = await lakehouseTables();
      if (seen.some((t) => t.toLowerCase().endsWith(want))) break;
      await new Promise((res) => setTimeout(res, 20_000));
    }
    expect(seen.map((t) => t.toLowerCase())).toContainEqual(expect.stringMatching(new RegExp(`mdm_pub.*${want}$`)));
  }, 12 * 60_000);

  // Phase 6: the ops commands work against the deployment and change nothing when dry.
  // Outbox only: a forced retention run would really delete what the environment's policies expire.
  test('a model administrator switches notifications on and off', async () => {
    expect(ok(await c.functions.setNotifications.invoke({ input: { modelCode: m, enabled: true } })).enabled).toBe(true);
    expect(ok(await c.functions.getNotifications.invoke({ input: { modelCode: m } })).changedBy).toBe(me);
    ok(await c.functions.setNotifications.invoke({ input: { modelCode: m, enabled: false } }));
  });

  test('runJobs dispatches the outbox', async () => {
    const out = await c.functions.runJobs.invoke({ input: { jobs: ['outbox'], force: true } });
    expect(out.map((j) => [j.name, j.outcome === 'failed'])).toEqual([['outbox', false]]);
  });

  test('a retention dry run deletes nothing', async () => {
    const run = ok(await c.functions.applyRetention.invoke({ input: { dryRun: true } }));
    expect(run.dryRun).toBe(true);
  });

  test('exporting the configuration and importing it back plans nothing', async () => {
    const fns = c.functions as unknown as Fns;
    const pkg = await exportConfig(fns, { withReferenceData: true });
    expect(pkg.models.some((x) => x.code === m)).toBe(true);
    const r = await importConfig(fns, pkg, { apply: false, allowConflicts: false, withReferenceData: true, log: () => {} });
    expect(r.plan.steps).toEqual([]);
    expect(r.plan.conflicts).toEqual([]);
  });
});