# Developer setup

All development runs against **rayfin-local**, a local Rayfin backend on SQLite. Nothing touches a Fabric workspace.

## Prerequisites
- Node.js ≥ 22.13 (the template requires it)
- PowerShell 7 (`pwsh`). Under Windows PowerShell 5.1, Defender may block rayfin-local.
  `winget install --id Microsoft.PowerShell --source winget`
- rayfin-local, installed from `pwsh`:
  `irm https://raw.githubusercontent.com/microsoft/rayfin-local/main/install.ps1 | iex`
  Then open a new terminal and run `rayfin-local --version`.

## Local MDM database (SQL Server)
MDM records live in a SQL Server database that only the Functions reach.
1. Install **SQL Server 2025 Developer** from https://www.microsoft.com/sql-server/sql-server-downloads (Basic install, default instance, Azure Extension off). The winget 2022 package's installer is retired.
2. As sysadmin (Windows auth): create DB `mdm_dev`, a SQL login `mdm_app` (the app; `db:migrate` takes away db_owner and grants only what it needs) and a SQL login `mdm_owner` (db_owner on `mdm_dev`; migrations and tests only), and set `LoginMode=2` plus TCP 1433 via `xp_instance_regwrite`.
3. Restart the service elevated: `Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -Command Restart-Service MSSQLSERVER'`.
4. Put both connection strings in `app/packages/tests/.env.local` (git-ignored), app login on the first line:
   `MDM_SQL_CONNECTION=Server=localhost,1433;Database=mdm_dev;User Id=mdm_app;Password=...;Encrypt=true;TrustServerCertificate=true`
   `MDM_SQL_ADMIN_CONNECTION=Server=localhost,1433;Database=mdm_dev;User Id=mdm_owner;Password=...;Encrypt=true;TrustServerCertificate=true`
   The Functions (`serve`) only ever get `MDM_SQL_CONNECTION`. `MDM_SQL_ADMIN_CONNECTION` is for `db:migrate` and the tests.

## Run
```powershell
cd app
npm install
rayfin-local doctor
$env:MDM_SQL_CONNECTION = (Get-Content packages/tests/.env.local)[0].Substring(19)  # functions read it
rayfin-local serve --reset          # clean auth DB; backend :7171, frontend :5173
```
- `--sign-in-as user:<email>` signs the browser in as a local test user, for role testing. `--sign-in-as none` shows the app's own sign-in. Restart `serve` to switch user.
- Functions are rebuilt on change and picked up by `serve` within a few seconds.

## Database schema and roles
```powershell
cd app
npm run db:migrate -- --grant admin@example.com:administrator --grant steward@example.com:steward
```
- Applies the `mdm` schema migrations (prints the applied versions, or "Schema up to date") over `MDM_SQL_ADMIN_CONNECTION`.
- Then `--app-user mdm_app` (passed by the script) applies the least-privilege grants: `mdm_app` leaves db_owner, gets `CREATE SCHEMA`/`CREATE TABLE`, read/write on the `mdm` tables, only `SELECT` on `mdm.SchemaVersion`, and only `SELECT, INSERT` on `mdm.SecurityLog` (append-only). If `mdm_app` owns the `mdm` schema (phase 1), ownership moves to `dbo`. Model schemas it creates are its own.
- `--grant email:role[:model[:entity]]` adds a role assignment. Roles: `administrator`, `steward`, `requestor`, `approver`, `readonly`. Without model/entity the grant covers everything. Scoped and per-entity grants are managed in the Security screen.
- A user with no role sees nothing. Sign in (see `--sign-in-as`) as a granted email.

## Upgrading from phase 1
In phase 1 `mdm_app` was db_owner and created the `mdm` schema, so it still owns it. To upgrade:
1. As sysadmin (Windows auth, e.g. `sqlcmd -S localhost -E -C`), create the owner login:
   ```sql
   CREATE LOGIN mdm_owner WITH PASSWORD = '<strong password>';
   GO
   USE mdm_dev;
   CREATE USER mdm_owner FOR LOGIN mdm_owner;
   ALTER ROLE db_owner ADD MEMBER mdm_owner;
   GO
   ```
2. Add the `MDM_SQL_ADMIN_CONNECTION=…User Id=mdm_owner…` line to `app/packages/tests/.env.local` (see above).
3. Run `npm run db:migrate` from `app/`. It moves the `mdm` schema from `mdm_app` to `dbo`, takes `mdm_app` out of db_owner and applies the grants. Re-running it is harmless. Without `MDM_SQL_ADMIN_CONNECTION` it refuses (`--app-user` needs an owner login).
4. Restart `serve`.

## Deployed grants
On Fabric the app connects as the owner of the app item, who has no user inside the database, so `--app-user` grants do not apply there. See [Who the app runs as](deploy.md#who-the-app-runs-as).

## Tests
From `app/`:
- `npm test`: frontend component tests, with axe accessibility checks.
- `npm run -w @rayfin-app/tests test -- --project unit`: pure query, validation and authz tests.
- `npm run test:int`: integration tests against `serve` and SQL Server. Needs `serve` running. Start `serve` without `--sign-in-as user:…`: the tests create and sign in their own users, and a pre-created sign-in user with the same email breaks that.

> ⚠️ `npm run test:int` **wipes the MDM database** (`mdm_dev`) and re-migrates it before running, and leaves its test models behind. It refuses to run against anything but `localhost` and a database named `*_dev` or `*_test`. Re-run `db:migrate --grant …` afterwards.

## Ops CLI
`npm run ops -- <command>` builds `packages/ops` and runs it against a **Fabric** deployment (the active entry in `rayfin/.deployments.json`, or `--deployment <name>`), signed in with the Rayfin CLI's cached account. It exports and imports configuration packages and manages retention; see [operations.md](operations.md) and [new-client.md](new-client.md). It does not talk to rayfin-local; locally, the planner and runner are covered by `npx vitest run --project unit config-plan` and `--project int config.int` in `packages/tests`.

## Never run locally
`npx rayfin dev`, `npm run dev`. These provision a backend **in Fabric**. `npx rayfin up` deploys to Fabric: use it only as described in [deploy.md](deploy.md).

## Known differences from Fabric
- rayfin-local 0.3.4 implements SDK 1.36/2.0. The scaffold uses 2.1.0, which `doctor` warns about.
- SQLite: decimals are stored as doubles, and text collation differs from MSSQL.
- Custom claims (`udf.authClaims`), `ctx.sql` and SQL connector aggregations are unsupported locally.
