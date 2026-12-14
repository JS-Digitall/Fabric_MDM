import { expect, test } from 'vitest';
import { migrate } from '../../functions/src/migrate.js';
import { ENTITY_INDEXES, ENTITY_INDEXES_BATCH, MIGRATIONS } from '../../functions/src/migrations/index.js';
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
