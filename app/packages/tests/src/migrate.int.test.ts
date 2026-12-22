import { expect, test } from 'vitest';
import { migrate } from '../../functions/src/migrate.js';
import { BLANK_SENSITIVE_BATCH, ENTITY_INDEXES, ENTITY_INDEXES_BATCH, MIGRATIONS } from '../../functions/src/migrations/index.js';
import { signInAs } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin } from './sql.js';

test('migrate twice applies nothing the second time', async () => {
  expect(await migrate(await sqlAdmin())).toEqual([]);
});

test('migration 7 creates the publication schema and the release table', async () => {
  const r = await (await sqlAdmin()).request().query(`SELECT SCHEMA_ID('pub') AS s, OBJECT_ID('mdm.Release') AS t`);
  expect(r.recordset[0].s).not.toBeNull();
  expect(r.recordset[0].t).not.toBeNull();
});

test('role assignment emails must be stored normalized', async () => {
  const db = await sqlAdmin();
  await expect(db.request().input('e', ' Admin@Example.com')
    .query(`INSERT INTO mdm.RoleAssignment (userEmail, role) VALUES (@e, 'administrator')`)).rejects.toThrow(/CHECK/i);
});

const indexNames = async (table: string) =>
  (await (await sqlAdmin()).request().input('t', table).query(`SELECT name FROM sys.indexes WHERE object_id = OBJECT_ID(@t)`))
    .recordset.map((r) => r.name as string);

test('v9 adds the history indexes', async () => {
  expect(await indexNames('mdm.MemberHistory')).toEqual(
    expect.arrayContaining(['IX_MemberHistory_changeRequestId', 'IX_MemberHistory_entity_changedAt']));
});

// migrate() has no target version, so re-run the v9 entity batch on a table whose indexes are dropped.
test('v9 indexes entity tables created before it', async () => {
  const db = await sqlAdmin();
  await db.request().batch(`IF SCHEMA_ID('v9t') IS NULL EXEC('CREATE SCHEMA v9t');
    IF OBJECT_ID('v9t.Old') IS NOT NULL DROP TABLE v9t.Old;
    DELETE FROM mdm.Entity WHERE code = 'Old' AND modelId IN (SELECT id FROM mdm.Model WHERE code = 'v9t');
    DELETE FROM mdm.Model WHERE code = 'v9t';
    CREATE TABLE v9t.Old (id uniqueidentifier NOT NULL PRIMARY KEY, name nvarchar(200) NULL, modifiedAt datetime2(3) NULL,
      scope1 nvarchar(100) NULL, scope2 nvarchar(100) NULL, scope3 nvarchar(100) NULL);
    INSERT INTO mdm.Model (code, name) VALUES ('v9t', 'v9t');
    INSERT INTO mdm.Entity (modelId, code, name) SELECT id, 'Old', 'Old' FROM mdm.Model WHERE code = 'v9t';`);
  try {
    expect(await indexNames('v9t.Old')).not.toContain('IX_name');
    await db.request().batch(ENTITY_INDEXES_BATCH);
    expect(await indexNames('v9t.Old')).toEqual(expect.arrayContaining(ENTITY_INDEXES.map(([n]) => n)));
    await db.request().batch(ENTITY_INDEXES_BATCH); // idempotent
  } finally {
    await db.request().batch(`DELETE FROM mdm.Entity WHERE code = 'Old' AND modelId IN (SELECT id FROM mdm.Model WHERE code = 'v9t');
      DELETE FROM mdm.Model WHERE code = 'v9t'; DROP TABLE v9t.Old; DROP SCHEMA v9t;`);
  }
});

test('v9 batch is a no-op without entities', async () => {
  await expect((await sqlAdmin()).request().batch(ENTITY_INDEXES_BATCH)).resolves.toBeDefined();
});

// Fabric mirroring skips tables without a primary key; the local database may predate this edit of v9, so check the DDL.
test('v9 gives mdm.Bootstrap a primary key', () => {
  const ddl = MIGRATIONS.find((x) => x.version === 9)!.batches.find((b) => b.includes('CREATE TABLE mdm.Bootstrap'))!;
  expect(ddl).toMatch(/PRIMARY KEY/);
});

test('v10 creates outbox, jobs and new retention categories', async () => {
  const db = await sqlAdmin();
  const o = await db.request().query(`SELECT OBJECT_ID('mdm.Outbox') AS o, OBJECT_ID('mdm.OutboxDelivery') AS d, OBJECT_ID('mdm.Job') AS j`);
  expect(o.recordset[0].o).not.toBeNull();
  expect(o.recordset[0].d).not.toBeNull();
  expect(o.recordset[0].j).not.toBeNull();
  const jobs = await db.request().query('SELECT name, everyMinutes FROM mdm.Job ORDER BY name');
  expect(jobs.recordset).toEqual([{ name: 'outbox', everyMinutes: 0 }, { name: 'retention', everyMinutes: 1440 }]);
  const keep = await db.request().query(`SELECT keepDays FROM mdm.RetentionPolicy WHERE category = 'outbox'`);
  expect(keep.recordset[0]?.keepDays).toBe(30);
  const tx = db.transaction();
  await tx.begin();
  try {
    await tx.request().query(`DELETE FROM mdm.RetentionPolicy WHERE category = 'releases'; INSERT INTO mdm.RetentionPolicy (category, keepDays, updatedBy) VALUES ('releases', 90, 'x')`);
    await expect(tx.request().query(`INSERT INTO mdm.Outbox (kind, modelCode, entityCode) VALUES ('nope', 'm', 'e')`)).rejects.toThrow(/CHECK/i);
  } finally {
    await tx.rollback().catch(() => undefined);
  }
});

test('v11 adds notification settings, bulk tracking and action ids', async () => {
  const db = await sqlAdmin();
  const o = await db.request().query(`SELECT OBJECT_ID('mdm.NotificationSetting') AS s, OBJECT_ID('mdm.NotificationAction') AS a,
    COL_LENGTH('mdm.Outbox', 'actionId') AS c`);
  expect(o.recordset[0].s).not.toBeNull();
  expect(o.recordset[0].a).not.toBeNull();
  expect(o.recordset[0].c).not.toBeNull();
  const tx = db.transaction();
  await tx.begin();
  try {
    await tx.request().query(`INSERT INTO mdm.SecurityLog (byEmail, action) VALUES ('x@example.com', 'notifications')`);
  } finally {
    await tx.rollback().catch(() => undefined);
  }
});

test('v12 adds the alert record', async () => {
  const o = await (await sqlAdmin()).request().query(`SELECT OBJECT_ID('mdm.Alert') AS a`);
  expect(o.recordset[0].a).not.toBeNull();
});

test('v13 adds change request attachments and their retention category', async () => {
  const o = await (await sqlAdmin()).request().query(`SELECT OBJECT_ID('mdm.ChangeRequestAttachment') AS a`);
  expect(o.recordset[0].a).not.toBeNull();
});

test('v14 keys bulk notification marks by model and entity', async () => {
  const c = await (await sqlAdmin()).request().query(`SELECT COL_LENGTH('mdm.NotificationAction', 'modelCode') AS m`);
  expect(c.recordset[0].m).not.toBeNull();
});

test('v19 clears sensitive values after the new constraint', () => {
  expect(MIGRATIONS.find((x) => x.version === 19)!.batches.at(-1)).toBe(BLANK_SENSITIVE_BATCH);
});

// 60 s: the first calls may meet a backend that is still warming up.
/** Category and Product (color, price, note, category) with two members, hierarchy Cats = Product by category; nothing published. */
async function sensitiveFixture() {
  await grant('admin@example.com', 'administrator');
  const { functions: f } = await signInAs('admin@example.com');
  const m = uniqueCode('V19');
  const must = async (r: Promise<{ ok: boolean }>) => expect(await r).toMatchObject({ ok: true });
  await must(f.createModel.invoke({ input: { code: m, name: m } }));
  for (const [code, isReference] of [['Category', true], ['Product', false]] as const) {
    await must(f.createEntity.invoke({ input: { modelCode: m, code, name: code, isReference } }));
  }
  const add = (a: { code: string; [k: string]: unknown }) => must(f.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Product', attribute: {
    name: a.code, mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...a } as never } }));
  await add({ code: 'color', dataType: 'text', length: 20 });
  await add({ code: 'price', dataType: 'decimal', precision: 18, scale: 3 });
  await add({ code: 'note', dataType: 'text' });
  await add({ code: 'category', dataType: 'reference', reference: { modelCode: m, entityCode: 'Category' } });
  const db = await sqlAdmin();
  await db.request().batch(`INSERT INTO [${m}].[Category] (code, name, status) VALUES ('C1', 'Fruit', 'active');
    INSERT INTO [${m}].[Product] (code, name, status, color, price, note, category) VALUES
      ('P1', 'Apple', 'active', 'red', 1.5, 'n1', 'C1'), ('P2', 'Pear', 'active', 'green', 2.125, 'n2', 'C1')`);
  await must(f.saveHierarchy.invoke({
    input: { modelCode: m, code: 'Cats', name: 'Cats', leaf: { modelCode: m, entityCode: 'Product' }, steps: [{ attributeCode: 'category' }] },
  }));
  return {
    m, db, add,
    publish: async () => {
      await must(f.publishEntity.invoke({ input: { modelCode: m, entityCode: 'Product' } }));
      await must(f.publishHierarchy.invoke({ input: { modelCode: m, hierarchyCode: 'Cats' } }));
    },
    // By SQL: the Function would clear the releases itself, which versions before 2.2 did not.
    markAll: `UPDATE a SET isSensitive = 1 FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId WHERE m.code = '${m}'`,
    columns: `SELECT name, TYPE_NAME(user_type_id) AS type, max_length, precision, scale, is_nullable FROM sys.columns
      WHERE object_id = OBJECT_ID('[pub].[${m}_Product]') ORDER BY name`,
    log: `SELECT byEmail, action, entityCode, [before], [after] FROM mdm.SecurityLog WHERE modelCode = '${m}' AND byEmail = 'upgrade' ORDER BY id`,
  };
}

test('v19 clears what was published before an attribute became sensitive', async () => {
  const { m, db, publish, markAll, columns, log } = await sensitiveFixture();
  await publish();
  await publish();
  await db.request().batch(markAll);
  const types = (await db.request().query(columns)).recordset;
  const rows = async () => (await db.request().query(`SELECT releaseNumber, code, name, color, price, note, category FROM [pub].[${m}_Product] ORDER BY releaseNumber, code`)).recordset;
  const before = await rows();
  expect(before[0]).toMatchObject({ color: 'red', price: 1.5, note: 'n1', category: 'C1' });

  await db.request().batch(BLANK_SENSITIVE_BATCH);

  expect(await rows()).toEqual(before.map((r) => ({ ...r, color: null, price: null, note: null, category: null })));
  expect((await db.request().query(columns)).recordset).toEqual(types);
  expect((await db.request().query(`SELECT DISTINCT code, name, parentLevel, parentCode FROM [pub].[${m}_Cats] ORDER BY code`)).recordset).toEqual(
    [['C1', 'Fruit'], ['P1', 'Apple'], ['P2', 'Pear']].map(([code, name]) => ({ code, name, parentLevel: null, parentCode: null })));
  const entries = (await db.request().query(log)).recordset;
  expect(entries.map((e) => ({ ...e, before: JSON.parse(e.before), after: JSON.parse(e.after) })).sort((a, b) => a.after.attributeCode.localeCompare(b.after.attributeCode)))
    .toEqual(['category', 'color', 'note', 'price'].map((attributeCode) => ({ byEmail: 'upgrade', action: 'fieldAccess', entityCode: 'Product',
      before: { attributeCode, isSensitive: true }, after: { attributeCode, isSensitive: true, releasesBlanked: true } })));

  await db.request().batch(BLANK_SENSITIVE_BATCH); // harmless
  expect(await rows()).toEqual(before.map((r) => ({ ...r, color: null, price: null, note: null, category: null })));
  expect((await db.request().query(columns)).recordset).toEqual(types);
}, 60_000);

test('v19 does nothing without releases', async () => {
  const { db, markAll, log } = await sensitiveFixture();
  await db.request().batch(markAll);
  await db.request().batch(BLANK_SENSITIVE_BATCH);
  expect((await db.request().query(log)).recordset).toEqual([]);
}, 60_000);

test('v19 skips what it cannot match and still clears the rest', async () => {
  const { m, db, add, publish, markAll, log } = await sensitiveFixture();
  await publish();
  await add({ code: 'late', dataType: 'int' }); // no column in the release
  // Rolled back: malformed definitions would break every later read of the catalog.
  const tx = db.transaction();
  await tx.begin();
  try {
    const definitions = ['not json', '', '5', '[]', '{}', '{"steps":null}', '{"steps":"category"}', '{"steps":["category",null,1]}', '{"steps":[["category"]]}',
      '{"steps":[{"attributeCode":5},{"attributeCode":{"a":1}},{}]}', `{"steps":[{"attributeCode":"${'x'.repeat(9000)}"}]}`];
    for (const [i, d] of definitions.entries()) {
      await tx.request().input('d', d).batch(`INSERT INTO mdm.Hierarchy (modelId, code, name, definition, updatedBy) SELECT id, 'Bad${i}', 'Bad', @d, 'x' FROM mdm.Model WHERE code = '${m}';
        INSERT INTO mdm.HierarchyRelease (modelCode, hierarchyCode, number, publishedBy, nodeCount) VALUES ('${m}', 'Bad${i}', 1, 'x', 3);
        SELECT * INTO [pub].[${m}_Bad${i}] FROM [pub].[${m}_Cats]`);
    }
    // Gone: a hierarchy release without its table. Foreign: a table of that name, but not published by this hierarchy. Category: a release without its table.
    // Product and the step in other letter case. publishedAt: an attribute code that is a fixed column of the release.
    await tx.request().batch(`INSERT INTO mdm.Hierarchy (modelId, code, name, definition, updatedBy)
        SELECT m.id, c.code, 'x', '{"steps":[{"attributeCode":"CATEGORY"}]}', 'x' FROM mdm.Model m CROSS JOIN (VALUES ('Gone'), ('Foreign'), ('Upper')) c(code) WHERE m.code = '${m}';
      INSERT INTO mdm.HierarchyRelease (modelCode, hierarchyCode, number, publishedBy, nodeCount) VALUES ('${m}', 'Gone', 1, 'x', 3), ('${m}', 'UPPER', 1, 'x', 3);
      SELECT * INTO [pub].[${m}_Foreign] FROM [pub].[${m}_Cats];
      SELECT * INTO [pub].[${m}_Upper] FROM [pub].[${m}_Cats];
      UPDATE mdm.Release SET entityCode = 'PRODUCT' WHERE modelCode = '${m}';
      INSERT INTO mdm.Release (modelCode, entityCode, number, publishedBy, memberCount) VALUES ('${m}', 'Category', 1, 'x', 1);
      INSERT INTO mdm.Attribute (entityId, code, name, dataType) SELECT e.id, c.code, 'x', 'text' FROM mdm.Entity e JOIN mdm.Model m ON m.id = e.modelId
        JOIN (VALUES ('Category', 'gone'), ('Product', 'publishedAt'), ('Product', 'releaseNumber')) c(entity, code) ON c.entity = e.code WHERE m.code = '${m}';
      INSERT INTO mdm.Model (code, name) VALUES ('${m}_Pro', 'x');
      INSERT INTO mdm.Entity (modelId, code, name) SELECT id, 'duct', 'x' FROM mdm.Model WHERE code = '${m}_Pro';
      SELECT * INTO [pub].[${m}_Pro_duct] FROM [pub].[${m}_Product];
      INSERT INTO mdm.Attribute (entityId, code, name, dataType, isSensitive) SELECT e.id, 'color', 'x', 'text', 1 FROM mdm.Entity e JOIN mdm.Model m ON m.id = e.modelId WHERE m.code = '${m}_Pro';
      ${markAll};
      UPDATE a SET retiredAt = SYSUTCDATETIME() FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId WHERE m.code = '${m}' AND a.code = 'color'`);

    await tx.request().batch(BLANK_SENSITIVE_BATCH);

    const cleared = (await tx.request().query(log)).recordset.map((e) => JSON.parse(e.after).attributeCode);
    expect(cleared.sort()).toEqual(['category', 'color', 'note', 'price']);
    const parents = async (h: string) => (await tx.request().query(`SELECT COUNT(parentCode) AS n FROM [pub].[${m}_${h}]`)).recordset[0].n;
    for (const h of ['Cats', 'Upper']) expect(await parents(h)).toBe(0);
    for (const h of ['Foreign', ...definitions.map((_, i) => `Bad${i}`)]) expect(await parents(h)).toBe(2);
    expect((await tx.request().query(`SELECT color FROM [pub].[${m}_Pro_duct] ORDER BY code`)).recordset).toEqual([{ color: 'red' }, { color: 'green' }]);
    expect((await tx.request().query(`SELECT code, color FROM [pub].[${m}_Product] WHERE releaseNumber = 1 AND publishedAt IS NOT NULL ORDER BY code`)).recordset)
      .toEqual([{ code: 'P1', color: null }, { code: 'P2', color: null }]);
  } finally {
    await tx.rollback().catch(() => undefined);
  }
}, 60_000);
