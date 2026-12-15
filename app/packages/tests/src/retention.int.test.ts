import sql from 'mssql';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { RetentionCategory } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

const ADMIN = 'retention-admin@example.com';
const OLD = 'DATEADD(day, -100, SYSUTCDATETIME())';
const NOW = 'SYSUTCDATETIME()';
const FIRST: RetentionCategory[] = ['history', 'changeRequests', 'securityLog'];
const ALL: RetentionCategory[] = [...FIRST, 'releases', 'outbox', 'attachments'];

let admin: TestClient;
let steward: TestClient;
const m = uniqueCode('r');

async function history(member: string, version: number, at: string, changeRequestId: string | null = null) {
  await (await sqlAdmin()).request().input('m', m).input('c', member).input('v', sql.Int, version).input('cr', sql.UniqueIdentifier, changeRequestId)
    .query(`INSERT INTO mdm.MemberHistory (modelCode, entityCode, memberCode, version, status, name, [values], changedBy, changedAt, channel, changeRequestId)
            VALUES (@m, 'E', @c, @v, 'active', @c, '{}', 'x@example.com', ${at}, 'ui', @cr)`);
}
async function request(member: string, state: string, at: string): Promise<string> {
  const r = await (await sqlAdmin()).request().input('m', m).input('c', member).input('s', state)
    .query<{ id: string }>(`INSERT INTO mdm.ChangeRequest (modelCode, entityCode, memberCode, kind, state, proposed, requestedBy, requestedAt, updatedAt)
            OUTPUT inserted.id VALUES (@m, 'E', @c, 'update', @s, '{}', 'x@example.com', ${at}, ${at})`);
  return r.recordset[0].id;
}
async function versions(member: string): Promise<number[]> {
  const r = await (await sqlAdmin()).request().input('m', m).input('c', member)
    .query<{ version: number }>(`SELECT version FROM mdm.MemberHistory WHERE modelCode = @m AND memberCode = @c ORDER BY version`);
  return r.recordset.map((x) => x.version);
}
async function requestExists(id: string): Promise<boolean> {
  const r = await (await sqlAdmin()).request().input('id', sql.UniqueIdentifier, id).query('SELECT COUNT(*) AS n FROM mdm.ChangeRequest WHERE id = @id');
  return r.recordset[0].n === 1;
}
const clearPolicies = () => Promise.all(ALL.map((category) => admin.functions.setRetention.invoke({ input: { category, keepDays: null } })));

beforeAll(async () => {
  await grant(ADMIN, 'administrator');
  await grant('retention-steward@example.com', 'steward', { model: m });
  admin = await signInAs(ADMIN);
  steward = await signInAs('retention-steward@example.com');
  await clearPolicies();
});
afterAll(async () => {
  await clearPolicies();
  // Put back the default migration 10 seeds, for tests that run later.
  await admin.functions.setRetention.invoke({ input: { category: 'outbox', keepDays: 30 } });
});

describe('retention (B-18)', () => {
  test('only a global administrator can see, set or run retention', async () => {
    await expect(steward.functions.getRetention.invoke({ input: {} })).rejects.toThrow(/Forbidden/);
    await expect(steward.functions.setRetention.invoke({ input: { category: 'history', keepDays: 30 } })).rejects.toThrow(/Forbidden/);
    await expect(steward.functions.applyRetention.invoke({ input: { dryRun: true } })).rejects.toThrow(/Forbidden/);
  });

  test('without policies everything is kept', async () => {
    expect(await admin.functions.getRetention.invoke({ input: {} })).toEqual([]);
    expect(await admin.functions.applyRetention.invoke({ input: { dryRun: true } })).toEqual({ ok: true, value: { dryRun: true, complete: true, categories: [] } });
  });

  test('keepDays must be a whole number of days from 30 to 36500, and the category known', async () => {
    for (const keepDays of [10, 29, 36501, 1.5]) {
      const r = await admin.functions.setRetention.invoke({ input: { category: 'history', keepDays } });
      expect(r, String(keepDays)).toMatchObject({ ok: false, errors: [{ field: 'keepDays', code: 'invalid' }] });
    }
    const r = await admin.functions.setRetention.invoke({ input: { category: 'members' as RetentionCategory, keepDays: 30 } });
    expect(r).toMatchObject({ ok: false, errors: [{ field: 'category', code: 'invalid' }] });
  });

  test('setting a policy is logged in the security log', async () => {
    const r = await admin.functions.setRetention.invoke({ input: { category: 'securityLog', keepDays: 400 } });
    expect(r).toMatchObject({ ok: true, value: { category: 'securityLog', keepDays: 400, updatedBy: ADMIN } });
    const log = await (await sqlAdmin()).request().input('by', ADMIN)
      .query<{ before: string | null; after: string }>(`SELECT TOP 1 [before], [after] FROM mdm.SecurityLog WHERE action = 'retention' AND byEmail = @by ORDER BY id DESC`);
    expect(JSON.parse(log.recordset[0].before ?? 'null')).toBeNull();
    expect(JSON.parse(log.recordset[0].after)).toEqual({ category: 'securityLog', keepDays: 400 });
    expect(await admin.functions.getRetention.invoke({ input: {} })).toMatchObject([{ category: 'securityLog', keepDays: 400 }]);
  });

  test('a run deletes old versions and closed requests, but never the latest version or what is still referenced', async () => {
    await history('A', 1, OLD); await history('A', 2, OLD); await history('A', 3, OLD);
    await history('B', 1, OLD);
    await history('C', 1, OLD); await history('C', 2, NOW);
    const withdrawn = await request('X', 'withdrawn', OLD);
    await (await sqlAdmin()).request().input('id', sql.UniqueIdentifier, withdrawn)
      .query(`INSERT INTO mdm.ChangeRequestComment (changeRequestId, author, body) VALUES (@id, 'x@example.com', 'old')`);
    const pending = await request('P', 'pending', OLD);
    const approved = await request('D', 'approved', OLD);
    await history('D', 1, NOW, approved);
    const rejected = await request('R', 'rejected', NOW);
    await (await sqlAdmin()).request().query(`INSERT INTO mdm.SecurityLog (at, byEmail, action) VALUES (${OLD}, 'old@example.com', 'grant')`);

    for (const category of FIRST) expect((await admin.functions.setRetention.invoke({ input: { category, keepDays: 30 } })).ok).toBe(true);

    const dry = await admin.functions.applyRetention.invoke({ input: { dryRun: true } });
    if (!dry.ok) throw new Error('dry run failed');
    expect(dry.value.complete).toBe(true);
    expect(dry.value.categories.map((c) => [c.category, c.keepDays, c.count])).toEqual([['history', 30, 3], ['changeRequests', 30, 1], ['securityLog', 30, 1]]);
    expect(await versions('A')).toEqual([1, 2, 3]);

    const run = await admin.functions.applyRetention.invoke({ input: { dryRun: false } });
    if (!run.ok) throw new Error('run failed');
    expect(run.value.categories.map((c) => c.count)).toEqual([3, 1, 1]);
    expect(await versions('A')).toEqual([3]);
    expect(await versions('B')).toEqual([1]);
    expect(await versions('C')).toEqual([2]);
    expect(await versions('D')).toEqual([1]);
    expect(await requestExists(withdrawn)).toBe(false);
    expect(await requestExists(pending)).toBe(true);
    expect(await requestExists(approved)).toBe(true);
    expect(await requestExists(rejected)).toBe(true);

    const log = await (await sqlAdmin()).request()
      .query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.SecurityLog WHERE byEmail = 'old@example.com'`);
    expect(log.recordset[0].n).toBe(0);
    const entry = await (await sqlAdmin()).request().input('by', ADMIN)
      .query<{ after: string }>(`SELECT TOP 1 [after] FROM mdm.SecurityLog WHERE action = 'retention' AND byEmail = @by ORDER BY id DESC`);
    expect(JSON.parse(entry.recordset[0].after)).toMatchObject({ dryRun: false, complete: true, categories: [{ category: 'history', count: 3 }, {}, {}] });
  });

  test('the app login purges the security log only through the procedure, never younger than the policy', async () => {
    const app = await sqlApp();
    await expect(app.request().query(`DELETE FROM mdm.SecurityLog WHERE 1 = 0`)).rejects.toThrow(/permission/i);
    // A cutoff in the future is clamped to the 30-day policy, so today's entries survive.
    const r = await app.request().input('cut', sql.DateTime2(3), new Date(Date.now() + 86_400_000))
      .query<{ deleted: number }>('EXEC mdm.PurgeSecurityLog @cutoff = @cut, @batch = 1000');
    expect(r.recordset[0].deleted).toBe(0);
  });
});

describe('release pruning and outbox cleanup (E5)', () => {
  const p = uniqueCode('rp');
  const attr = { code: 'color', name: 'color', dataType: 'text', length: 20, mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null } as never;
  const publish = async (entityCode: string) => {
    const r = await admin.functions.publishEntity.invoke({ input: { modelCode: p, entityCode } });
    if (!r.ok) throw new Error('publish failed');
  };
  const age = (entityCode: string, numbers: string) => sqlAdmin().then((db) => db.request().input('m', p).input('e', entityCode)
    .query(`UPDATE mdm.Release SET publishedAt = ${OLD} WHERE modelCode = @m AND entityCode = @e AND number IN (${numbers})`));
  const releases = async (entityCode: string) => (await admin.functions.listReleases.invoke({ input: { modelCode: p, entityCode } })).map((r) => r.number);
  const pubReleases = async (entityCode: string) => (await (await sqlAdmin()).request()
    .query<{ n: number }>(`SELECT DISTINCT releaseNumber AS n FROM [pub].[${p}_${entityCode}] ORDER BY releaseNumber`)).recordset.map((r) => r.n);
  const apply = async (dryRun = false) => {
    const r = await admin.functions.applyRetention.invoke({ input: { dryRun } });
    if (!r.ok) throw new Error('run failed');
    return r.value;
  };
  const policy = async (category: RetentionCategory) => {
    expect((await admin.functions.setRetention.invoke({ input: { category, keepDays: 30 } })).ok).toBe(true);
  };

  beforeAll(async () => {
    expect((await admin.functions.createModel.invoke({ input: { code: p, name: 'Prune' } })).ok).toBe(true);
    for (const e of ['Three', 'Only', 'Gone', 'Dry']) {
      expect((await admin.functions.createEntity.invoke({ input: { modelCode: p, code: e, name: e, isReference: false } })).ok).toBe(true);
      expect((await admin.functions.addAttribute.invoke({ input: { modelCode: p, entityCode: e, attribute: attr } })).ok).toBe(true);
      expect((await admin.functions.createMember.invoke({ input: { modelCode: p, entityCode: e, code: 'A', values: { color: 'red' } } })).ok).toBe(true);
      // Created members are drafts; releases only copy active ones, and the pub rows are what pruning must delete.
      await (await sqlAdmin()).request().query(`UPDATE [${p}].[${e}] SET status = 'active'`);
    }
  });
  afterEach(clearPolicies);

  test('releases older than the cutoff are pruned, the latest kept', async () => {
    for (let i = 0; i < 3; i++) await publish('Three');
    await age('Three', '1, 2, 3');
    await policy('releases');
    const run = await apply();
    expect(run.categories.find((c) => c.category === 'releases')?.count).toBe(2);
    expect(await releases('Three')).toEqual([3]);
    expect(await pubReleases('Three')).toEqual([3]);
  });

  test("an entity's only release is kept even when old", async () => {
    await publish('Only');
    await age('Only', '1');
    await policy('releases');
    await apply();
    expect(await releases('Only')).toEqual([1]);
  });

  test('hierarchy releases are pruned the same way: rows and release, the latest of each hierarchy kept', async () => {
    const db = await sqlAdmin();
    const ok = <T extends { ok: boolean }>(r: T) => { expect(r.ok).toBe(true); return r; };
    ok(await admin.functions.addAttribute.invoke({ input: { modelCode: p, entityCode: 'Only',
      attribute: { ...(attr as object), code: 'up', dataType: 'reference', length: null, reference: { modelCode: p, entityCode: 'Three' } } as never } }));
    await db.request().query(`UPDATE [${p}].[Only] SET up = 'A'`);
    for (const code of ['Tree', 'Single']) {
      ok(await admin.functions.saveHierarchy.invoke({ input: { modelCode: p, code, name: code, leaf: { modelCode: p, entityCode: 'Only' }, steps: [{ attributeCode: 'up' }] } }));
    }
    for (const code of ['Tree', 'Tree', 'Tree', 'Single']) ok(await admin.functions.publishHierarchy.invoke({ input: { modelCode: p, hierarchyCode: code } }));
    await db.request().input('m', p).query(`UPDATE mdm.HierarchyRelease SET publishedAt = ${OLD} WHERE modelCode = @m`);
    await policy('releases');
    expect((await apply(true)).categories.find((c) => c.category === 'releases')?.count).toBe(2);
    await apply();
    const kept = async (code: string) => ({
      releases: (await admin.functions.listHierarchyReleases.invoke({ input: { modelCode: p, hierarchyCode: code } })).map((r) => r.number),
      rows: (await db.request().query<{ n: number }>(`SELECT DISTINCT releaseNumber AS n FROM [pub].[${p}_${code}] ORDER BY releaseNumber`)).recordset.map((r) => r.n),
    });
    expect(await kept('Tree')).toEqual({ releases: [3], rows: [3] });
    expect(await kept('Single')).toEqual({ releases: [1], rows: [1] });
  });

  test('a release whose pub table is gone is still removed', async () => {
    await publish('Gone');
    await publish('Gone');
    await age('Gone', '1, 2');
    await (await sqlAdmin()).request().query(`DROP TABLE [pub].[${p}_Gone]`);
    await policy('releases');
    await apply();
    expect(await releases('Gone')).toEqual([2]);
  });

  test('dry run counts releases without deleting', async () => {
    await publish('Dry');
    await publish('Dry');
    await age('Dry', '1, 2');
    await policy('releases');
    const run = await apply(true);
    expect(run.categories.find((c) => c.category === 'releases')?.count).toBeGreaterThanOrEqual(1);
    expect(await releases('Dry')).toEqual([2, 1]);
  });

  test('outbox cleanup keeps pending and dead events', async () => {
    const db = await sqlAdmin();
    const ins = (state: string) => db.request().input('m', p).input('s', state).query<{ id: string }>(
      `INSERT INTO mdm.Outbox (at, kind, modelCode, entityCode, state) OUTPUT inserted.id VALUES (${OLD}, 'member.changed', @m, 'Three', @s)`);
    const ids = [] as string[];
    for (const s of ['done', 'pending', 'dead']) ids.push((await ins(s)).recordset[0].id);
    await policy('outbox');
    await apply();
    const left = await db.request().query<{ state: string }>(`SELECT state FROM mdm.Outbox WHERE id IN (${ids.join(',')}) ORDER BY id`);
    expect(left.recordset.map((r) => r.state)).toEqual(['pending', 'dead']);
  });
});

describe('attachment retention (E8)', () => {
  const attach = async (requestId: string) => {
    const r = await (await sqlAdmin()).request().input('id', sql.UniqueIdentifier, requestId)
      .query<{ id: string }>(`INSERT INTO mdm.ChangeRequestAttachment (changeRequestId, fileName, contentType, size, content, uploadedBy)
        OUTPUT inserted.id VALUES (@id, 'a.pdf', 'application/pdf', 3, 0x010203, 'x@example.com')`);
    return r.recordset[0].id;
  };
  const exists = async (id: string) => ((await (await sqlAdmin()).request().input('id', sql.UniqueIdentifier, id)
    .query<{ n: number }>('SELECT COUNT(*) AS n FROM mdm.ChangeRequestAttachment WHERE id = @id')).recordset[0].n === 1);

  test('drops attachments of requests closed before the cutoff, keeps open and recent ones and the requests', async () => {
    await clearPolicies();
    const oldClosed = await request('AT1', 'approved', OLD);
    const oldOpen = await request('AT2', 'pending', OLD);
    const recent = await request('AT3', 'rejected', NOW);
    const [a, b, c] = [await attach(oldClosed), await attach(oldOpen), await attach(recent)];
    expect((await admin.functions.setRetention.invoke({ input: { category: 'attachments', keepDays: 30 } })).ok).toBe(true);
    const run = await admin.functions.applyRetention.invoke({ input: { dryRun: false } });
    if (!run.ok) throw new Error('run failed');
    expect(run.value.categories.find((x) => x.category === 'attachments')?.count).toBeGreaterThanOrEqual(1);
    expect([await exists(a), await exists(b), await exists(c)]).toEqual([false, true, true]);
    expect(await requestExists(oldClosed)).toBe(true);
    await clearPolicies();
  });

  test('deleting an expired request deletes its attachments', async () => {
    await clearPolicies();
    const gone = await request('AT4', 'withdrawn', OLD);
    const a = await attach(gone);
    await admin.functions.setRetention.invoke({ input: { category: 'changeRequests', keepDays: 30 } });
    await admin.functions.applyRetention.invoke({ input: { dryRun: false } });
    expect(await requestExists(gone)).toBe(false);
    expect(await exists(a)).toBe(false);
    await clearPolicies();
  });
});
