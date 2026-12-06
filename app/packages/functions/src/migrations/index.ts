// Versioned migrations for the `mdm` system schema. Each entry is a list of batches
// (CREATE SCHEMA must start a batch), applied in one transaction with its SchemaVersion row.
// Never edit a released migration; add a new version.

export interface Migration { version: number; batches: string[] }

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    batches: [
      `CREATE SCHEMA mdm`,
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
];
