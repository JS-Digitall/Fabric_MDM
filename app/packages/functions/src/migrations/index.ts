// Versioned migrations for the `mdm` system schema. Each entry is a list of batches
// (CREATE SCHEMA must start a batch), applied in one transaction with its SchemaVersion row.
// Never edit a released migration; add a new version.

export interface Migration { version: number; batches: string[] }

/** Paging, search and row-scope indexes every entity table carries (v9; also created with new tables). */
// Frozen with v9 once released: a later change to this list needs a new migration.
export const ENTITY_INDEXES: readonly (readonly [name: string, column: string])[] = [
  ['IX_modifiedAt', 'modifiedAt'], ['IX_name', 'name'],
  ['IX_scope1', 'scope1'], ['IX_scope2', 'scope2'], ['IX_scope3', 'scope3'],
];

/** Creates the missing ENTITY_INDEXES on every existing entity table. Idempotent; a no-op without entities. */
export const ENTITY_INDEXES_BATCH = `DECLARE @s nvarchar(max) = N'';
SELECT @s += N'CREATE INDEX ' + QUOTENAME(i.n) + N' ON ' + QUOTENAME(m.code) + N'.' + QUOTENAME(e.code) + N' (' + QUOTENAME(i.c) + N');'
FROM mdm.Entity e JOIN mdm.Model m ON m.id = e.modelId
CROSS JOIN (VALUES ${ENTITY_INDEXES.map(([n, c]) => `(N'${n}', N'${c}')`).join(', ')}) i(n, c)
WHERE OBJECT_ID(QUOTENAME(m.code) + N'.' + QUOTENAME(e.code)) IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM sys.indexes x WHERE x.object_id = OBJECT_ID(QUOTENAME(m.code) + N'.' + QUOTENAME(e.code)) AND x.name = i.n);
EXEC sp_executesql @s;`;

/** Marks a database that already has grants or a security log as bootstrapped, so the secret never re-grants there. */
export const BOOTSTRAP_BACKFILL_BATCH = `INSERT INTO mdm.Bootstrap (doneAt)
SELECT SYSUTCDATETIME()
WHERE EXISTS (SELECT 1 FROM mdm.RoleAssignment) OR EXISTS (SELECT 1 FROM mdm.SecurityLog)`;

/**
 * Clears attributes that are already sensitive from every release, for good, and logs what it cleared; what `blankPublished` does when one is marked.
 * - Entity tables: the column is dropped and added, because start-up must not depend on the number of releases. A NOT NULL column is a fixed one of the
 *   release, never an attribute's. Safe to repeat, but then the empty column is replaced and logged again.
 * - Hierarchy tables: one UPDATE each. The steps are walked as `resolveLevels` does; a definition that doesn't resolve is skipped.
 * COLLATE DATABASE_DEFAULT: names from sys and JSON may have another collation than the database.
 */
export const BLANK_SENSITIVE_BATCH = `DECLARE @step TABLE (h uniqueidentifier, n int, code nvarchar(4000));
INSERT @step SELECT x.id, TRY_CAST(s.[key] AS int), JSON_VALUE(CASE WHEN s.type = 5 THEN s.value END, '$.attributeCode')
FROM mdm.Hierarchy x CROSS APPLY OPENJSON(CASE WHEN ISJSON(x.definition) = 1 THEN x.definition END) d
CROSS APPLY OPENJSON(CASE WHEN d.[key] = 'steps' AND d.type = 4 THEN d.value END) s;
DECLARE @use TABLE (h uniqueidentifier, a uniqueidentifier);
WITH w AS (
  SELECT x.id AS h, 0 AS n, e.id AS entityId, CAST(NULL AS uniqueidentifier) AS a, 0 AS self
  FROM mdm.Hierarchy x CROSS APPLY (SELECT CASE WHEN ISJSON(x.definition) = 1 THEN x.definition END AS def) d
  JOIN mdm.Model m ON m.code = JSON_VALUE(d.def, '$.leaf.modelCode') COLLATE DATABASE_DEFAULT
  JOIN mdm.Entity e ON e.modelId = m.id AND e.code = JSON_VALUE(d.def, '$.leaf.entityCode') COLLATE DATABASE_DEFAULT
  UNION ALL
  SELECT w.h, w.n + 1, a.referenceEntityId, a.id, CASE WHEN a.referenceEntityId = w.entityId THEN 1 ELSE 0 END
  FROM w JOIN @step s ON s.h = w.h AND s.n = w.n
  JOIN mdm.Attribute a ON a.entityId = w.entityId AND a.code COLLATE Latin1_General_BIN2 = s.code COLLATE Latin1_General_BIN2
  WHERE w.self = 0 AND w.n < 9 AND a.dataType = 'reference' AND a.referenceEntityId IS NOT NULL AND a.retiredAt IS NULL)
INSERT @use SELECT w.h, w.a FROM w JOIN mdm.Attribute a ON a.id = w.a AND a.isSensitive = 1
WHERE (SELECT MAX(x.n) FROM w x WHERE x.h = w.h) = (SELECT COUNT(*) FROM @step s WHERE s.h = w.h);
DECLARE @s nvarchar(max) = N'DECLARE @cleared TABLE (id uniqueidentifier);'
+ ISNULL((SELECT STRING_AGG(CAST(N'ALTER TABLE ' + t.name + N' DROP COLUMN ' + p.col + N'; ALTER TABLE ' + t.name + N' ADD ' + p.col + N' ' + p.type + N' NULL;
INSERT @cleared VALUES (''' + CAST(a.id AS nvarchar(36)) + N''');' AS nvarchar(max)), N'')
  FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId
  CROSS APPLY (SELECT N'[pub].' + QUOTENAME(m.code + N'_' + e.code) AS name) t
  CROSS APPLY (SELECT QUOTENAME(c.name) COLLATE DATABASE_DEFAULT AS col, CASE TYPE_NAME(c.system_type_id)
      WHEN N'nvarchar' THEN N'nvarchar(' + CASE c.max_length WHEN -1 THEN N'max' ELSE CAST(c.max_length / 2 AS nvarchar(10)) END + N')'
      WHEN N'decimal' THEN N'decimal(' + CAST(c.precision AS nvarchar(10)) + N',' + CAST(c.scale AS nvarchar(10)) + N')'
      WHEN N'datetime2' THEN N'datetime2(' + CAST(c.scale AS nvarchar(10)) + N')'
      ELSE TYPE_NAME(c.system_type_id) END COLLATE DATABASE_DEFAULT AS type
    FROM sys.columns c WHERE c.object_id = OBJECT_ID(t.name) AND c.name = a.code COLLATE DATABASE_DEFAULT AND c.is_nullable = 1) p
  WHERE a.isSensitive = 1 AND EXISTS (SELECT 1 FROM mdm.Release r WHERE r.modelCode = m.code AND r.entityCode = e.code)), N'')
+ ISNULL((SELECT STRING_AGG(CAST(N'INSERT @cleared SELECT a.id FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId
WHERE a.id IN (' + u.ids + N') AND EXISTS (SELECT 1 FROM ' + t.name + N' p WHERE p.modelCode = m.code AND p.entityCode = e.code AND p.parentCode IS NOT NULL);
UPDATE p SET parentLevel = NULL, parentCode = NULL FROM ' + t.name + N' p WHERE p.parentCode IS NOT NULL AND EXISTS (
  SELECT 1 FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId
  WHERE a.id IN (' + u.ids + N') AND m.code = p.modelCode AND e.code = p.entityCode);' AS nvarchar(max)), N'')
  FROM (SELECT h, STRING_AGG(CAST(N'''' + CAST(a AS nvarchar(36)) + N'''' AS nvarchar(max)), N',') AS ids FROM @use GROUP BY h) u
  JOIN mdm.Hierarchy x ON x.id = u.h JOIN mdm.Model m ON m.id = x.modelId
  CROSS APPLY (SELECT N'[pub].' + QUOTENAME(m.code + N'_' + x.code) AS name) t
  WHERE EXISTS (SELECT 1 FROM mdm.HierarchyRelease r WHERE r.modelCode = m.code AND r.hierarchyCode = x.code)
    AND (SELECT COUNT(*) FROM sys.columns c WHERE c.object_id = OBJECT_ID(t.name) AND c.name IN (N'modelCode', N'entityCode', N'parentLevel', N'parentCode')) = 4), N'')
+ N'INSERT INTO mdm.SecurityLog (byEmail, action, modelCode, entityCode, [before], [after])
SELECT N''upgrade'', N''fieldAccess'', m.code, e.code, N''{"attributeCode":"'' + STRING_ESCAPE(a.code, ''json'') + N''","isSensitive":true}'',
  N''{"attributeCode":"'' + STRING_ESCAPE(a.code, ''json'') + N''","isSensitive":true,"releasesBlanked":true}''
FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId WHERE a.id IN (SELECT c.id FROM @cleared c);';
EXEC sp_executesql @s;`;

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    batches: [
      `CREATE SCHEMA mdm AUTHORIZATION dbo`,
      `CREATE TABLE mdm.SchemaVersion (
         version int NOT NULL PRIMARY KEY,
         appliedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())`,
      `CREATE TABLE mdm.Model (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         code nvarchar(64) NOT NULL UNIQUE,
         name nvarchar(200) NOT NULL,
         description nvarchar(2000) NULL,
         owners nvarchar(1000) NULL,
         createdBy nvarchar(254) NULL,
         createdAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())`,
      `CREATE TABLE mdm.Entity (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         modelId uniqueidentifier NOT NULL REFERENCES mdm.Model(id),
         code nvarchar(64) NOT NULL,
         name nvarchar(200) NOT NULL,
         description nvarchar(2000) NULL,
         isReference bit NOT NULL DEFAULT 0,
         editMode nvarchar(10) NOT NULL DEFAULT 'direct' CHECK (editMode IN ('direct','approval')),
         scopeAttr1 nvarchar(64) NULL, scopeAttr2 nvarchar(64) NULL, scopeAttr3 nvarchar(64) NULL,
         owners nvarchar(1000) NULL,
         createdBy nvarchar(254) NULL,
         createdAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         CONSTRAINT UQ_Entity_model_code UNIQUE (modelId, code))`,
      `CREATE TABLE mdm.Attribute (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         entityId uniqueidentifier NOT NULL REFERENCES mdm.Entity(id),
         code nvarchar(64) NOT NULL,
         name nvarchar(200) NOT NULL,
         description nvarchar(2000) NULL,
         dataType nvarchar(10) NOT NULL CHECK (dataType IN ('text','int','decimal','date','bool','reference')),
         length int NULL, precision int NULL, scale int NULL,
         mandatory bit NOT NULL DEFAULT 0,
         defaultValue nvarchar(4000) NULL,
         displayOrder int NOT NULL DEFAULT 0,
         displayWidth int NULL,
         isSensitive bit NOT NULL DEFAULT 0,
         referenceEntityId uniqueidentifier NULL REFERENCES mdm.Entity(id),
         CONSTRAINT UQ_Attribute_entity_code UNIQUE (entityId, code))`,
      `CREATE TABLE mdm.RoleAssignment (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         userEmail nvarchar(254) NOT NULL CHECK (userEmail = LOWER(LTRIM(RTRIM(userEmail))) COLLATE Latin1_General_BIN2),
         role nvarchar(20) NOT NULL CHECK (role IN ('administrator','steward','requestor','approver','readonly')),
         modelCode nvarchar(64) NULL, entityCode nvarchar(64) NULL,
         scope1 nvarchar(100) NULL, scope2 nvarchar(100) NULL, scope3 nvarchar(100) NULL)`,
      `CREATE INDEX IX_RoleAssignment_userEmail ON mdm.RoleAssignment (userEmail)`,
      `CREATE TABLE mdm.MemberHistory (
         id bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,
         modelCode nvarchar(64) NOT NULL, entityCode nvarchar(64) NOT NULL, memberCode nvarchar(100) NOT NULL,
         version int NOT NULL,
         status nvarchar(20) NOT NULL,
         name nvarchar(200) NULL,
         [values] nvarchar(max) NOT NULL,
         changedBy nvarchar(254) NOT NULL,
         changedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         channel nvarchar(10) NOT NULL CHECK (channel IN ('ui','grid','import','api','rollback')),
         changeRequestId uniqueidentifier NULL,
         CONSTRAINT UQ_MemberHistory_version UNIQUE (modelCode, entityCode, memberCode, version))`,
    ],
  },
  {
    version: 2,
    batches: [
      `CREATE TABLE mdm.AttributePermission (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         attributeId uniqueidentifier NOT NULL REFERENCES mdm.Attribute(id) ON DELETE CASCADE,
         role nvarchar(20) NOT NULL CHECK (role IN ('administrator','steward','requestor','approver','readonly')),
         access nvarchar(5) NOT NULL CHECK (access IN ('none','read','write')),
         CONSTRAINT UQ_AttributePermission_attribute_role UNIQUE (attributeId, role))`,
      `CREATE TABLE mdm.SecurityLog (
         id bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,
         at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         byEmail nvarchar(254) NOT NULL,
         action nvarchar(12) NOT NULL CHECK (action IN ('grant','update','revoke','fieldAccess','owners')),
         modelCode nvarchar(64) NULL, entityCode nvarchar(64) NULL,
         [before] nvarchar(max) NULL,
         [after] nvarchar(max) NULL)`,
      `CREATE INDEX IX_SecurityLog_model ON mdm.SecurityLog (modelCode, id DESC)`,
      `ALTER TABLE mdm.RoleAssignment ADD grantedBy nvarchar(254) NULL, grantedAt datetime2(3) NULL`,
    ],
  },
  {
    version: 3,
    batches: [
      `CREATE TABLE mdm.ChangeRequest (
         id uniqueidentifier NOT NULL DEFAULT NEWID() PRIMARY KEY,
         modelCode nvarchar(64) NOT NULL, entityCode nvarchar(64) NOT NULL, memberCode nvarchar(100) NOT NULL,
         kind nvarchar(10) NOT NULL CHECK (kind IN ('create','update','status')),
         state nvarchar(10) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','withdrawn')),
         revision int NOT NULL DEFAULT 1,
         baseVersion int NULL,
         proposed nvarchar(max) NOT NULL,
         scope1 nvarchar(100) NULL, scope2 nvarchar(100) NULL, scope3 nvarchar(100) NULL,
         currentScope1 nvarchar(100) NULL, currentScope2 nvarchar(100) NULL, currentScope3 nvarchar(100) NULL,
         requestedBy nvarchar(254) NOT NULL,
         requestedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         updatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         decidedBy nvarchar(254) NULL,
         decidedAt datetime2(3) NULL,
         channel nvarchar(10) NOT NULL DEFAULT 'ui' CHECK (channel IN ('ui','grid','api')),
         batchId uniqueidentifier NULL)`,
      `CREATE UNIQUE INDEX UX_ChangeRequest_open ON mdm.ChangeRequest (modelCode, entityCode, memberCode) WHERE state = 'pending'`,
      `CREATE INDEX IX_ChangeRequest_requester ON mdm.ChangeRequest (requestedBy, requestedAt DESC)`,
      `CREATE INDEX IX_ChangeRequest_entity_state ON mdm.ChangeRequest (modelCode, entityCode, state)`,
      `CREATE TABLE mdm.ChangeRequestComment (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         changeRequestId uniqueidentifier NOT NULL REFERENCES mdm.ChangeRequest(id),
         author nvarchar(254) NOT NULL,
         createdAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         body nvarchar(4000) NOT NULL)`,
      `CREATE INDEX IX_ChangeRequestComment_request ON mdm.ChangeRequestComment (changeRequestId, createdAt)`,
    ],
  },
  {
    version: 4,
    batches: [
      `ALTER TABLE mdm.MemberHistory ADD restoredFrom int NULL`,
      `ALTER TABLE mdm.ChangeRequest ADD restoredFrom int NULL`,
      // The channel CHECK of migration 3 is inline, so SQL Server named it; look the name up.
      `DECLARE @n sysname = (SELECT cc.name FROM sys.check_constraints cc
         JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
         WHERE cc.parent_object_id = OBJECT_ID('mdm.ChangeRequest') AND c.name = 'channel');
       DECLARE @s nvarchar(400) = N'ALTER TABLE mdm.ChangeRequest DROP CONSTRAINT ' + QUOTENAME(@n);
       EXEC sp_executesql @s;`,
      `ALTER TABLE mdm.ChangeRequest ADD CONSTRAINT CK_ChangeRequest_channel CHECK (channel IN ('ui','grid','api','rollback'))`,
    ],
  },
  {
    version: 5,
    batches: [
      `ALTER TABLE mdm.ChangeRequest DROP CONSTRAINT CK_ChangeRequest_channel`,
      `ALTER TABLE mdm.ChangeRequest ADD CONSTRAINT CK_ChangeRequest_channel CHECK (channel IN ('ui','grid','import','api','rollback'))`,
    ],
  },
  {
    version: 6,
    batches: [
      `CREATE TABLE mdm.DuplicateRule (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         entityId uniqueidentifier NOT NULL REFERENCES mdm.Entity(id),
         name nvarchar(200) NOT NULL,
         fields nvarchar(4000) NOT NULL,
         updatedBy nvarchar(254) NOT NULL,
         updatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         CONSTRAINT UQ_DuplicateRule_entity_name UNIQUE (entityId, name))`,
      `CREATE INDEX IX_DuplicateRule_entity ON mdm.DuplicateRule (entityId)`,
    ],
  },
  {
    version: 7,
    batches: [
      // Publication snapshots (B-26). Fabric mirrors every table to OneLake; a Lakehouse shortcut exposes pub.
      `IF SCHEMA_ID('pub') IS NULL EXEC('CREATE SCHEMA pub AUTHORIZATION dbo')`,
      `CREATE TABLE mdm.Release (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         modelCode nvarchar(64) NOT NULL,
         entityCode nvarchar(64) NOT NULL,
         number int NOT NULL,
         publishedBy nvarchar(254) NOT NULL,
         publishedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         memberCount int NOT NULL,
         note nvarchar(500) NULL,
         CONSTRAINT UQ_Release UNIQUE (modelCode, entityCode, number))`,
    ],
  },
  {
    version: 8,
    batches: [
      // Retention (B-18). No row = keep forever.
      `CREATE TABLE mdm.RetentionPolicy (
         category nvarchar(20) NOT NULL PRIMARY KEY CHECK (category IN ('history','changeRequests','securityLog')),
         keepDays int NOT NULL CHECK (keepDays BETWEEN 30 AND 36500),
         updatedBy nvarchar(254) NOT NULL,
         updatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())`,
      `CREATE INDEX IX_MemberHistory_changedAt ON mdm.MemberHistory (changedAt)`,
      `CREATE INDEX IX_SecurityLog_at ON mdm.SecurityLog (at)`,
      // The action CHECK of migration 2 is inline, so SQL Server named it; look the name up.
      `DECLARE @n sysname = (SELECT cc.name FROM sys.check_constraints cc
         JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
         WHERE cc.parent_object_id = OBJECT_ID('mdm.SecurityLog') AND c.name = 'action');
       DECLARE @s nvarchar(400) = N'ALTER TABLE mdm.SecurityLog DROP CONSTRAINT ' + QUOTENAME(@n);
       EXEC sp_executesql @s;`,
      `ALTER TABLE mdm.SecurityLog ADD CONSTRAINT CK_SecurityLog_action CHECK (action IN ('grant','update','revoke','fieldAccess','owners','retention'))`,
      // The app login may not DELETE from the security log; this dbo-owned procedure (ownership chaining)
      // deletes one batch, never anything younger than the stored policy allows.
      `CREATE PROCEDURE mdm.PurgeSecurityLog @cutoff datetime2(3), @batch int AS
       BEGIN
         SET NOCOUNT ON;
         DECLARE @keep int = (SELECT keepDays FROM mdm.RetentionPolicy WHERE category = 'securityLog');
         IF @keep IS NULL BEGIN SELECT 0 AS deleted; RETURN; END;
         DECLARE @limit datetime2(3) = DATEADD(day, -@keep, SYSUTCDATETIME());
         IF @cutoff > @limit SET @cutoff = @limit;
         DELETE TOP (@batch) FROM mdm.SecurityLog WHERE at < @cutoff;
         SELECT @@ROWCOUNT AS deleted;
       END`,
    ],
  },
  {
    version: 9,
    batches: [
      // Release 1.1: indexes for change-request lookups, per-entity history, paging, search and row scope.
      `CREATE INDEX IX_MemberHistory_changeRequestId ON mdm.MemberHistory (changeRequestId)`,
      `CREATE INDEX IX_MemberHistory_entity_changedAt ON mdm.MemberHistory (modelCode, entityCode, changedAt)`,
      ENTITY_INDEXES_BATCH,
      // Grants are made by email; the caller's first sign-in binds them to their stable Rayfin user id (sub).
      `ALTER TABLE mdm.RoleAssignment ADD userId nvarchar(128) NULL`,
      `CREATE INDEX IX_RoleAssignment_userId ON mdm.RoleAssignment (userId) WHERE userId IS NOT NULL`,
      // The requester's user id, so ownership (four-eyes, "mine") survives an email change. NULL on pre-1.1 rows.
      `ALTER TABLE mdm.ChangeRequest ADD requestedById nvarchar(128) NULL`,
      `CREATE INDEX IX_ChangeRequest_requestedById ON mdm.ChangeRequest (requestedById, requestedAt DESC) WHERE requestedById IS NOT NULL`,
      // The first administrator is bootstrapped once; a later revoke of every administrator must not re-grant.
      `CREATE TABLE mdm.Bootstrap (id int IDENTITY(1,1) NOT NULL PRIMARY KEY, doneAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())`,
      BOOTSTRAP_BACKFILL_BATCH,
    ],
  },
  {
    version: 10,
    batches: [
      // E5 outbox: one event per change, written in the change's transaction. Keys only, never attribute values.
      `CREATE TABLE mdm.Outbox (
         id bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,
         at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         kind nvarchar(30) NOT NULL CHECK (kind IN ('member.changed','request.submitted','request.updated','request.withdrawn',
           'request.decided','request.commented','release.published')),
         modelCode nvarchar(64) NOT NULL, entityCode nvarchar(64) NOT NULL, memberCode nvarchar(100) NULL,
         changeRequestId uniqueidentifier NULL, version int NULL, actorEmail nvarchar(254) NULL, channel nvarchar(10) NULL,
         invocationId nvarchar(64) NULL,
         state nvarchar(10) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','dead')))`,
      `CREATE INDEX IX_Outbox_state ON mdm.Outbox (state, id)`,
      // Delivery per handler, so one failing handler never resends another's message.
      `CREATE TABLE mdm.OutboxDelivery (
         eventId bigint NOT NULL REFERENCES mdm.Outbox (id) ON DELETE CASCADE,
         handler nvarchar(50) NOT NULL,
         state nvarchar(10) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','dead')),
         attempts int NOT NULL DEFAULT 0,
         nextAttemptAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         lastError nvarchar(1000) NULL,
         deliveredAt datetime2(3) NULL,
         PRIMARY KEY (eventId, handler))`,
      `CREATE TABLE mdm.Job (
         name nvarchar(30) NOT NULL PRIMARY KEY,
         everyMinutes int NOT NULL,
         enabled bit NOT NULL DEFAULT 1,
         leaseUntil datetime2(3) NULL,
         lastStartedAt datetime2(3) NULL,
         lastFinishedAt datetime2(3) NULL,
         lastOutcome nvarchar(10) NULL CHECK (lastOutcome IN ('ok','partial','failed')),
         lastResult nvarchar(max) NULL,
         lastRunBy nvarchar(254) NULL)`,
      `INSERT INTO mdm.Job (name, everyMinutes) VALUES ('outbox', 0), ('retention', 1440)`,
      // The category CHECK of migration 8 is inline, so SQL Server named it; look the name up.
      `DECLARE @n sysname = (SELECT cc.name FROM sys.check_constraints cc
         JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
         WHERE cc.parent_object_id = OBJECT_ID('mdm.RetentionPolicy') AND c.name = 'category');
       DECLARE @s nvarchar(400) = N'ALTER TABLE mdm.RetentionPolicy DROP CONSTRAINT ' + QUOTENAME(@n);
       EXEC sp_executesql @s;`,
      `ALTER TABLE mdm.RetentionPolicy ADD CONSTRAINT CK_RetentionPolicy_category
         CHECK (category IN ('history','changeRequests','securityLog','releases','outbox'))`,
      // Done outbox events would grow without bound, so this is the one category with a default policy.
      `INSERT INTO mdm.RetentionPolicy (category, keepDays, updatedBy) VALUES ('outbox', 30, 'system')`,
      `ALTER TABLE mdm.SecurityLog DROP CONSTRAINT CK_SecurityLog_action`,
      `ALTER TABLE mdm.SecurityLog ADD CONSTRAINT CK_SecurityLog_action
         CHECK (action IN ('grant','update','revoke','fieldAccess','owners','retention','jobs'))`,
      `CREATE INDEX IX_Release_publishedAt ON mdm.Release (publishedAt)`,
    ],
  },
  {
    version: 11,
    batches: [
      // E7 notifications: one id per bulk action, so a 500-row save sends one summary instead of 500 messages.
      `ALTER TABLE mdm.Outbox ADD actionId uniqueidentifier NULL`,
      // A model without a row is off.
      `CREATE TABLE mdm.NotificationSetting (
         modelCode nvarchar(64) NOT NULL PRIMARY KEY,
         enabled bit NOT NULL,
         changedBy nvarchar(254) NOT NULL,
         changedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())`,
      // Highest outbox id a bulk summary already covered, per action and event kind.
      `CREATE TABLE mdm.NotificationAction (
         actionId uniqueidentifier NOT NULL,
         kind nvarchar(30) NOT NULL,
         coveredUpToId bigint NOT NULL,
         PRIMARY KEY (actionId, kind))`,
      `ALTER TABLE mdm.SecurityLog DROP CONSTRAINT CK_SecurityLog_action`,
      `ALTER TABLE mdm.SecurityLog ALTER COLUMN action nvarchar(20) NOT NULL`,
      `ALTER TABLE mdm.SecurityLog ADD CONSTRAINT CK_SecurityLog_action
         CHECK (action IN ('grant','update','revoke','fieldAccess','owners','retention','jobs','notifications'))`,
    ],
  },
  {
    version: 12,
    batches: [
      // E4b: failed calls already reported (telemetry operation_Id), so overlapping checks alert once. Kept 7 days.
      `CREATE TABLE mdm.Alert (
         ref nvarchar(64) NOT NULL PRIMARY KEY,
         functionName nvarchar(128) NOT NULL,
         occurredAt datetime2(3) NOT NULL,
         raisedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())`,
    ],
  },
  {
    version: 13,
    batches: [
      // E8: files on change requests, kept in the database so MDM's row scope decides who reads them (B-17).
      `CREATE TABLE mdm.ChangeRequestAttachment (
         id uniqueidentifier NOT NULL DEFAULT NEWID() PRIMARY KEY,
         changeRequestId uniqueidentifier NOT NULL REFERENCES mdm.ChangeRequest (id) ON DELETE CASCADE,
         fileName nvarchar(255) NOT NULL,
         contentType nvarchar(100) NOT NULL,
         size int NOT NULL,
         content varbinary(max) NOT NULL,
         uploadedBy nvarchar(254) NOT NULL,
         uploadedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())`,
      `CREATE INDEX IX_ChangeRequestAttachment_request ON mdm.ChangeRequestAttachment (changeRequestId)`,
      `ALTER TABLE mdm.RetentionPolicy DROP CONSTRAINT CK_RetentionPolicy_category`,
      `ALTER TABLE mdm.RetentionPolicy ADD CONSTRAINT CK_RetentionPolicy_category
         CHECK (category IN ('history','changeRequests','securityLog','releases','outbox','attachments'))`,
    ],
  },
  {
    version: 14,
    batches: [
      // A bulk decision may span models: each model's summary is covered on its own (review fix).
      `DROP TABLE mdm.NotificationAction`,
      `CREATE TABLE mdm.NotificationAction (
         actionId uniqueidentifier NOT NULL,
         kind nvarchar(30) NOT NULL,
         modelCode nvarchar(64) NOT NULL,
         entityCode nvarchar(64) NOT NULL,
         coveredUpToId bigint NOT NULL,
         PRIMARY KEY (actionId, kind, modelCode, entityCode))`,
    ],
  },
  {
    version: 15,
    batches: [
      // 1.3: a retired attribute is hidden everywhere; its column and history stay.
      `ALTER TABLE mdm.Attribute ADD retiredAt datetime2(3) NULL`,
      `ALTER TABLE mdm.SecurityLog DROP CONSTRAINT CK_SecurityLog_action`,
      `ALTER TABLE mdm.SecurityLog ADD CONSTRAINT CK_SecurityLog_action
         CHECK (action IN ('grant','update','revoke','fieldAccess','owners','retention','jobs','notifications','attribute'))`,
    ],
  },
  {
    version: 16,
    batches: [
      // E9: business rules per entity, when they last changed / were last run over all members, and each member's stored verdict.
      // A user attribute of that name would collide with the member columns added below; user data is never renamed here.
      `DECLARE @c nvarchar(max) = (SELECT TOP 1 m.code + N'.' + e.code + N'.' + a.code
         FROM mdm.Attribute a JOIN mdm.Entity e ON e.id = a.entityId JOIN mdm.Model m ON m.id = e.modelId
         WHERE a.code IN (N'validationStatus', N'validationIssues') ORDER BY m.code, e.code, a.code);
IF @c IS NOT NULL
BEGIN
  DECLARE @msg nvarchar(max) = N'Attribute ' + @c + N' clashes with a column the upgrade adds. Rename that attribute before upgrading.';
  THROW 50000, @msg, 1;
END`,
      `CREATE TABLE mdm.BusinessRule (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         entityId uniqueidentifier NOT NULL REFERENCES mdm.Entity(id),
         name nvarchar(200) NOT NULL,
         description nvarchar(1000) NULL,
         enabled bit NOT NULL,
         priority int NOT NULL,
         definition nvarchar(max) NOT NULL,
         updatedBy nvarchar(254) NOT NULL,
         updatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         CONSTRAINT UQ_BusinessRule_entity_name UNIQUE (entityId, name))`,
      `CREATE INDEX IX_BusinessRule_entity ON mdm.BusinessRule (entityId)`,
      `ALTER TABLE mdm.Entity ADD rulesChangedAt datetime2(3) NULL, rulesValidatedAt datetime2(3) NULL`,
      `DECLARE @s nvarchar(max) = N'';
SELECT @s += N'ALTER TABLE ' + QUOTENAME(m.code) + N'.' + QUOTENAME(e.code)
  + N' ADD validationStatus nvarchar(20) NOT NULL DEFAULT ''notValidated'', validationIssues nvarchar(4000) NULL;'
FROM mdm.Entity e JOIN mdm.Model m ON m.id = e.modelId
WHERE OBJECT_ID(QUOTENAME(m.code) + N'.' + QUOTENAME(e.code)) IS NOT NULL
  AND COL_LENGTH(QUOTENAME(m.code) + N'.' + QUOTENAME(e.code), N'validationStatus') IS NULL;
EXEC sp_executesql @s;`,
      `ALTER TABLE mdm.SecurityLog DROP CONSTRAINT CK_SecurityLog_action`,
      `ALTER TABLE mdm.SecurityLog ADD CONSTRAINT CK_SecurityLog_action
         CHECK (action IN ('grant','update','revoke','fieldAccess','owners','retention','jobs','notifications','attribute','businessRule','validate'))`,
    ],
  },
  {
    version: 17,
    batches: [
      // E10: derived hierarchies per model; the definition is the stored JSON HierarchyDefinition.
      `CREATE TABLE mdm.Hierarchy (
         id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
         modelId uniqueidentifier NOT NULL REFERENCES mdm.Model(id),
         code nvarchar(64) NOT NULL,
         name nvarchar(200) NOT NULL,
         description nvarchar(1000) NULL,
         definition nvarchar(max) NOT NULL,
         updatedBy nvarchar(254) NOT NULL,
         updatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         CONSTRAINT UQ_Hierarchy_model_code UNIQUE (modelId, code))`,
      // Releases are numbered per hierarchy; the key doubles as the unique constraint (Fabric mirroring needs a primary key).
      `CREATE TABLE mdm.HierarchyRelease (
         modelCode nvarchar(64) NOT NULL,
         hierarchyCode nvarchar(64) NOT NULL,
         number int NOT NULL,
         publishedBy nvarchar(254) NOT NULL,
         publishedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
         nodeCount int NOT NULL,
         note nvarchar(500) NULL,
         CONSTRAINT PK_HierarchyRelease PRIMARY KEY (modelCode, hierarchyCode, number))`,
      // The kind CHECK of migration 10 is inline, so SQL Server named it; look the name up.
      `DECLARE @n sysname = (SELECT cc.name FROM sys.check_constraints cc
         JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
         WHERE cc.parent_object_id = OBJECT_ID('mdm.Outbox') AND c.name = 'kind');
       DECLARE @s nvarchar(400) = N'ALTER TABLE mdm.Outbox DROP CONSTRAINT ' + QUOTENAME(@n);
       EXEC sp_executesql @s;`,
      `ALTER TABLE mdm.Outbox ADD CONSTRAINT CK_Outbox_kind CHECK (kind IN ('member.changed','request.submitted','request.updated',
         'request.withdrawn','request.decided','request.commented','release.published','hierarchy.published'))`,
      `ALTER TABLE mdm.SecurityLog DROP CONSTRAINT CK_SecurityLog_action`,
      `ALTER TABLE mdm.SecurityLog ADD CONSTRAINT CK_SecurityLog_action
         CHECK (action IN ('grant','update','revoke','fieldAccess','owners','retention','jobs','notifications','attribute','businessRule','validate','hierarchy'))`,
    ],
  },
  {
    version: 18,
    batches: [
      // E12: a model is locked while administrators fix it, then committed as one numbered model version.
      `ALTER TABLE mdm.Model ADD lockedBy nvarchar(254) NULL, lockedAt datetime2(3) NULL, lockNote nvarchar(500) NULL`,
      `CREATE TABLE mdm.ModelVersion (
         modelCode nvarchar(64) NOT NULL,
         number int NOT NULL,
         label nvarchar(200) NULL,
         committedBy nvarchar(254) NOT NULL,
         committedAt datetime2(3) NOT NULL,
         PRIMARY KEY (modelCode, number))`,
      `ALTER TABLE mdm.Release ADD modelVersion int NULL`,
      `ALTER TABLE mdm.HierarchyRelease ADD modelVersion int NULL`,
      // Downstream selects every release of one model version from here.
      `CREATE TABLE pub.ModelVersion (
         modelCode nvarchar(64) NOT NULL,
         versionNumber int NOT NULL,
         label nvarchar(200) NULL,
         committedBy nvarchar(254) NOT NULL,
         committedAt datetime2(3) NOT NULL,
         kind nvarchar(10) NOT NULL,
         code nvarchar(64) NOT NULL,
         releaseNumber int NOT NULL,
         PRIMARY KEY (modelCode, versionNumber, kind, code))`,
      `ALTER TABLE mdm.Outbox DROP CONSTRAINT CK_Outbox_kind`,
      `ALTER TABLE mdm.Outbox ADD CONSTRAINT CK_Outbox_kind CHECK (kind IN ('member.changed','request.submitted','request.updated',
         'request.withdrawn','request.decided','request.commented','release.published','hierarchy.published','model.locked','model.unlocked','model.committed'))`,
      `ALTER TABLE mdm.SecurityLog DROP CONSTRAINT CK_SecurityLog_action`,
      `ALTER TABLE mdm.SecurityLog ADD CONSTRAINT CK_SecurityLog_action
         CHECK (action IN ('grant','update','revoke','fieldAccess','owners','retention','jobs','notifications','attribute','businessRule','validate','hierarchy','lock','unlock','commit'))`,
    ],
  },
  {
    version: 19,
    batches: [
      // In the order a commit takes them (model row, then releases), so a commit still running on an older instance cannot deadlock with the upgrade.
      'SELECT TOP 1 1 AS x FROM mdm.Model WITH (TABLOCK, HOLDLOCK)',
      'SELECT TOP 1 1 AS x FROM mdm.Release WITH (TABLOCKX, HOLDLOCK)',
      `ALTER TABLE mdm.SecurityLog DROP CONSTRAINT CK_SecurityLog_action`,
      `ALTER TABLE mdm.SecurityLog ADD CONSTRAINT CK_SecurityLog_action
         CHECK (action IN ('grant','update','revoke','fieldAccess','owners','retention','jobs','notifications','attribute','businessRule','validate','hierarchy','lock','unlock','commit','entity'))`,
      BLANK_SENSITIVE_BATCH,
    ],
  },
];
