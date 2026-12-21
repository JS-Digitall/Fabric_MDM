import sql from 'mssql';

/**
 * Least-privilege grants for the app login's database user, run with an owner connection after
 * migrating. Idempotent. The user name is only ever QUOTENAME'd server-side.
 */
export async function applyAppGrants(db: sql.ConnectionPool, appUser: string): Promise<void> {
  await db.request().input('u', sql.NVarChar(128), appUser).query(`
    IF DATABASE_PRINCIPAL_ID(@u) IS NULL THROW 50000, 'App user does not exist in this database', 1;
    DECLARE @q nvarchar(258) = QUOTENAME(@u), @s nvarchar(max) = N'';
    IF IS_ROLEMEMBER('db_owner', @u) = 1 SET @s += N'ALTER ROLE db_owner DROP MEMBER ' + @q + N';';
    -- Phase 1 created mdm as the app user, which would leave it CONTROL over the system schema.
    IF SCHEMA_ID(N'mdm') IS NOT NULL AND (SELECT principal_id FROM sys.schemas WHERE name = N'mdm') = DATABASE_PRINCIPAL_ID(@u)
      SET @s += N'ALTER AUTHORIZATION ON SCHEMA::mdm TO dbo;';
    SET @s += N'GRANT CREATE SCHEMA, CREATE TABLE TO ' + @q + N';';
    SELECT @s += N'GRANT ' + CASE t.name WHEN N'SecurityLog' THEN N'SELECT, INSERT' WHEN N'SchemaVersion' THEN N'SELECT' ELSE N'SELECT, INSERT, UPDATE, DELETE' END
               + N' ON mdm.' + QUOTENAME(t.name) + N' TO ' + @q + N';'
      FROM sys.tables t WHERE t.schema_id = SCHEMA_ID(N'mdm');
    -- Phase 1 granted full DML on SchemaVersion; only migrations (owner) write it.
    IF OBJECT_ID(N'mdm.SchemaVersion') IS NOT NULL SET @s += N'REVOKE INSERT, UPDATE, DELETE ON mdm.SchemaVersion FROM ' + @q + N';';
    -- Retention deletes security log entries only through this procedure.
    IF OBJECT_ID(N'mdm.PurgeSecurityLog') IS NOT NULL SET @s += N'GRANT EXECUTE ON mdm.PurgeSecurityLog TO ' + @q + N';';
    -- Data schemas created before the app user owned them (the owner already has every right).
    SELECT @s += N'GRANT ALTER, CONTROL ON SCHEMA::' + QUOTENAME(s.name) + N' TO ' + @q + N';'
      FROM sys.schemas s
      WHERE s.schema_id BETWEEN 5 AND 16383 AND s.name <> N'mdm' AND s.principal_id <> DATABASE_PRINCIPAL_ID(@u)
        AND (s.name = N'pub' OR s.name IN (SELECT code FROM mdm.Model));
    EXEC sp_executesql @s;`);
}
