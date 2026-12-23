import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { FieldError, Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

let m: string;
let admin: TestClient;
let modelAdmin: TestClient;
let steward: TestClient;

const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e: FieldError) => `${e.field}:${e.message}`).join());
  return r.value;
};
const q = async <T>(text: string) => (await (await sqlAdmin()).request().input('m', m).query<T>(text)).recordset;
const lockOf = async () => (await modelAdmin.functions.getCatalog.invoke({ input: {} })).models.find((x) => x.code === m)?.lock ?? null;
const commit = (c: TestClient, label?: string) => c.functions.commitModel.invoke({ input: { modelCode: m, ...(label ? { label } : {}) } });
const lock = async () => value(await modelAdmin.functions.lockModel.invoke({ input: { modelCode: m } }));
const releaseRows = () => q<{ kind: string; code: string; number: number; modelVersion: number | null }>(
  `SELECT 'entity' AS kind, entityCode AS code, number, modelVersion FROM mdm.Release WHERE modelCode = @m
   UNION ALL SELECT 'hierarchy', hierarchyCode, number, modelVersion FROM mdm.HierarchyRelease WHERE modelCode = @m ORDER BY kind, code, number`);
const versionCount = async () => (await q<{ n: number }>('SELECT COUNT(*) AS n FROM mdm.ModelVersion WHERE modelCode = @m'))[0].n;
const attr = (code: string, entityCode: string) => ({
  code, name: code, dataType: 'reference', mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: { modelCode: m, entityCode },
}) as never;

beforeAll(async () => {
  m = uniqueCode('cmt');
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: m } }));
  for (const [e, isReference] of [['Category', true], ['Product', false]] as const) {
    value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: e, name: e, isReference } }));
  }
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Product', attribute: attr('category', 'Category') } }));
  await (await sqlAdmin()).request().query(`
    INSERT INTO [${m}].[Category] (code, name, status) VALUES ('ROOT', 'Root', 'active');
    INSERT INTO [${m}].[Product] (code, name, status, category) VALUES ('P1', 'P1', 'active', 'ROOT'), ('P2', 'P2', 'active', 'ROOT');`);
  value(await admin.functions.saveHierarchy.invoke({
    input: { modelCode: m, code: 'Tree', name: 'Tree', leaf: { modelCode: m, entityCode: 'Product' }, steps: [{ attributeCode: 'category' }] },
  }));
  await grant('cadmin@example.com', 'administrator', { model: m });
  await grant('csteward@example.com', 'steward', { model: m });
  modelAdmin = await signInAs('cadmin@example.com');
  steward = await signInAs('csteward@example.com');
});

describe('commitModel refused', () => {
  test('an open model: only the lock error', async () => {
    const r = await commit(modelAdmin);
    expect(r.ok ? [] : r.errors.map((e) => [e.field, e.message])).toEqual([['modelCode', 'Lock the model before committing']]);
  });

  test('warnings and stale rules: every reason at once, nothing written, still locked (Review Focus 3)', async () => {
    await lock();
    await q(`UPDATE [${m}].[Category] SET validationStatus = 'warnings'; UPDATE [${m}].[Product] SET validationStatus = 'warnings'`);
    const rule = (enabled: boolean, id?: string) => admin.functions.saveBusinessRule.invoke({ input: { modelCode: m, entityCode: 'Product', id, name: 'need', priority: 10, enabled,
      definition: { when: null, then: [{ kind: 'required', field: 'category' }], else: [], severity: 'warning' } } as never });
    const { id } = value(await rule(true));
    const r = await commit(modelAdmin);
    expect(r.ok ? [] : r.errors.map((e) => [e.field, e.code, e.message])).toEqual([
      ['Category', 'invalid', 'Category: 1 members with warnings'],
      ['Product', 'invalid', 'Product: 2 members with warnings'],
      ['Product', 'invalid', 'Product: rules changed since the last validate all'],
    ]);
    expect(await releaseRows()).toEqual([]);
    expect(await versionCount()).toBe(0);
    expect(await lockOf()).not.toBeNull();
    value(await rule(false, id));
    await q(`UPDATE [${m}].[Category] SET validationStatus = 'valid'; UPDATE [${m}].[Product] SET validationStatus = 'valid'`);
  });

  test('a publish failing mid-commit rolls everything back (Review Focus 4)', async () => {
    // Product is published after Category; its pre-created table has none of the release columns.
    await q(`CREATE TABLE [pub].[${m}_Product] (x int)`);
    await expect(commit(modelAdmin)).rejects.toThrow();
    expect(await releaseRows()).toEqual([]);
    expect(await versionCount()).toBe(0);
    expect(await q(`SELECT OBJECT_ID('[pub].[${m}_Category]') AS id`)).toEqual([{ id: null }]);
    expect(await lockOf()).not.toBeNull();
    await q(`DROP TABLE [pub].[${m}_Product]`);
  });

  test('a steward and an entity administrator are forbidden', async () => {
    await expect(commit(steward)).rejects.toThrow(/forbidden/i);
    await grant('ceadmin@example.com', 'administrator', { model: m, entity: 'Product' });
    await expect(commit(await signInAs('ceadmin@example.com'))).rejects.toThrow(/forbidden/i);
  });
});

describe('commitModel', () => {
  test('version 1: a release of every entity and hierarchy, pub.ModelVersion, unlocked, logged and emitted', async () => {
    const v = value(await commit(modelAdmin, '  Q4 close  '));
    expect(v).toMatchObject({ number: 1, label: 'Q4 close', committedBy: 'cadmin@example.com' });
    expect(Date.now() - Date.parse(v.committedAt)).toBeLessThan(60_000);
    expect(v.releases).toEqual([
      { kind: 'entity', code: 'Category', releaseNumber: 1 }, { kind: 'entity', code: 'Product', releaseNumber: 1 }, { kind: 'hierarchy', code: 'Tree', releaseNumber: 1 },
    ]);
    expect(await releaseRows()).toEqual([
      { kind: 'entity', code: 'Category', number: 1, modelVersion: 1 }, { kind: 'entity', code: 'Product', number: 1, modelVersion: 1 },
      { kind: 'hierarchy', code: 'Tree', number: 1, modelVersion: 1 },
    ]);
    expect((await modelAdmin.functions.listReleases.invoke({ input: { modelCode: m, entityCode: 'Product' } }))[0]).toMatchObject({ number: 1, memberCount: 2, modelVersion: 1 });
    expect((await modelAdmin.functions.listHierarchyReleases.invoke({ input: { modelCode: m, hierarchyCode: 'Tree' } }))[0]).toMatchObject({ number: 1, modelVersion: 1 });
    const pub = await q<Record<string, unknown>>('SELECT versionNumber, label, committedBy, kind, code, releaseNumber FROM pub.ModelVersion WHERE modelCode = @m ORDER BY kind, code');
    expect(pub).toEqual([
      { versionNumber: 1, label: 'Q4 close', committedBy: 'cadmin@example.com', kind: 'entity', code: 'Category', releaseNumber: 1 },
      { versionNumber: 1, label: 'Q4 close', committedBy: 'cadmin@example.com', kind: 'entity', code: 'Product', releaseNumber: 1 },
      { versionNumber: 1, label: 'Q4 close', committedBy: 'cadmin@example.com', kind: 'hierarchy', code: 'Tree', releaseNumber: 1 },
    ]);
    expect(await lockOf()).toBeNull();
    const events = await q<{ kind: string; entityCode: string; memberCode: string | null; version: number }>(
      "SELECT kind, entityCode, memberCode, version FROM mdm.Outbox WHERE modelCode = @m AND kind IN ('release.published','hierarchy.published','model.committed') ORDER BY id");
    expect(events).toEqual([
      { kind: 'release.published', entityCode: 'Category', memberCode: null, version: 1 },
      { kind: 'release.published', entityCode: 'Product', memberCode: null, version: 1 },
      { kind: 'hierarchy.published', entityCode: 'Product', memberCode: 'Tree', version: 1 },
      { kind: 'model.committed', entityCode: '', memberCode: null, version: 1 },
    ]);
    const log = await q<{ byEmail: string; after: string }>("SELECT byEmail, [after] FROM mdm.SecurityLog WHERE action = 'commit' AND modelCode = @m");
    expect(log.map((x) => [x.byEmail, JSON.parse(x.after).number])).toEqual([['cadmin@example.com', 1]]);
  });

  test('after a relock the next commit is version 2; versions are listed newest first to any reader', async () => {
    await lock();
    expect(value(await commit(modelAdmin))).toMatchObject({ number: 2, label: null });
    const list = await steward.functions.listModelVersions.invoke({ input: { modelCode: m } });
    expect(list.map((v) => [v.number, v.label, v.releases.map((r) => `${r.kind}:${r.code}:${r.releaseNumber}`)])).toEqual([
      [2, null, ['entity:Category:2', 'entity:Product:2', 'hierarchy:Tree:2']],
      [1, 'Q4 close', ['entity:Category:1', 'entity:Product:1', 'hierarchy:Tree:1']],
    ]);
    await grant('coutsider@example.com', 'steward', { model: uniqueCode('cmo') });
    await expect((await signInAs('coutsider@example.com')).functions.listModelVersions.invoke({ input: { modelCode: m } })).rejects.toThrow(/forbidden/i);
  });
});

test('the two queries in docs/api.md: a release without active members has no rows', async () => {
  const p = `[pub].[${m}_Product]`;
  const latest = `SELECT DISTINCT releaseNumber AS n FROM ${p} WHERE releaseNumber = (SELECT MAX(releaseNumber) FROM ${p})`;
  const ofVersion = (v: number) => `SELECT DISTINCT p.releaseNumber AS n FROM ${p} p JOIN pub.ModelVersion v ON v.releaseNumber = p.releaseNumber
    WHERE v.modelCode = @m AND v.versionNumber = ${v} AND v.kind = 'entity' AND v.code = 'Product'`;
  await q(`UPDATE [${m}].[Product] SET status = 'inactive'`);
  await lock();
  expect(value(await commit(modelAdmin)).number).toBe(3);
  await q(`UPDATE [${m}].[Product] SET status = 'active'`);
  expect(await q(latest)).toEqual([{ n: 2 }]);
  expect(await q(ofVersion(3))).toEqual([]);
  expect(await q(ofVersion(1))).toEqual([{ n: 1 }]);
});

describe('release retention after commits (Review Focus 5)', () => {
  afterAll(async () => { value(await admin.functions.setRetention.invoke({ input: { category: 'releases', keepDays: null } })); });

  test('versioned releases and their pub rows are kept, an older unversioned one is pruned', async () => {
    for (let i = 0; i < 2; i++) value(await admin.functions.publishEntity.invoke({ input: { modelCode: m, entityCode: 'Category' } }));
    await q("UPDATE mdm.Release SET publishedAt = DATEADD(day, -100, SYSUTCDATETIME()) WHERE modelCode = @m; UPDATE mdm.HierarchyRelease SET publishedAt = DATEADD(day, -100, SYSUTCDATETIME()) WHERE modelCode = @m");
    value(await admin.functions.setRetention.invoke({ input: { category: 'releases', keepDays: 30 } }));
    value(await admin.functions.applyRetention.invoke({ input: { dryRun: false } }));
    expect((await releaseRows()).map((r) => `${r.code}:${r.number}:${r.modelVersion}`)).toEqual([
      'Category:1:1', 'Category:2:2', 'Category:3:3', 'Category:5:null', 'Product:1:1', 'Product:2:2', 'Product:3:3', 'Tree:1:1', 'Tree:2:2', 'Tree:3:3',
    ]);
    expect((await q<{ n: number }>(`SELECT DISTINCT releaseNumber AS n FROM [pub].[${m}_Category] ORDER BY n`)).map((r) => r.n)).toEqual([1, 2, 3, 5]);
  });
});
