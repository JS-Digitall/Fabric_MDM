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
    SET @s += N'GRANT CREATE SCHEMA, CREATE TABLE TO ' + @q + N';';
    SELECT @s += N'GRANT ' + CASE WHEN t.name = N'SecurityLog' THEN N'SELECT, INSERT' ELSE N'SELECT, INSERT, UPDATE, DELETE' END
               + N' ON mdm.' + QUOTENAME(t.name) + N' TO ' + @q + N';'
      FROM sys.tables t WHERE t.schema_id = SCHEMA_ID(N'mdm');
    -- Data schemas created before the app user owned them (the owner already has every right).
    SELECT @s += N'GRANT ALTER, CONTROL ON SCHEMA::' + QUOTENAME(s.name) + N' TO ' + @q + N';'
      FROM sys.schemas s
      WHERE s.schema_id BETWEEN 5 AND 16383 AND s.name <> N'mdm' AND s.principal_id <> DATABASE_PRINCIPAL_ID(@u);
    EXEC sp_executesql @s;`);
}
