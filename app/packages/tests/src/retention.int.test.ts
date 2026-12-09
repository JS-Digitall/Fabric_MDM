import sql from 'mssql';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { RetentionCategory } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

const ADMIN = 'retention-admin@example.com';
const OLD = 'DATEADD(day, -100, SYSUTCDATETIME())';
const NOW = 'SYSUTCDATETIME()';
const ALL: RetentionCategory[] = ['history', 'changeRequests', 'securityLog'];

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
afterAll(clearPolicies);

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
    const r = await admin.functions.setRetention.invoke({ input: { category: 'attachments' as RetentionCategory, keepDays: 30 } });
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

    for (const category of ALL) expect((await admin.functions.setRetention.invoke({ input: { category, keepDays: 30 } })).ok).toBe(true);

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
