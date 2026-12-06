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
2. As sysadmin (Windows auth): create DB `mdm_dev` and a SQL login `mdm_app` (db_owner for now), and set `LoginMode=2` plus TCP 1433 via `xp_instance_regwrite`.
3. Restart the service elevated: `Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -Command Restart-Service MSSQLSERVER'`.
4. Put the connection string in `app/packages/tests/.env.local` (git-ignored):
   `MDM_SQL_CONNECTION=Server=localhost,1433;Database=mdm_dev;User Id=mdm_app;Password=...;Encrypt=true;TrustServerCertificate=true`

## Run
```powershell
cd app
npm install
rayfin-local doctor
$env:MDM_SQL_CONNECTION = (Get-Content packages/tests/.env.local)[0].Substring(19)  # functions read it
rayfin-local serve --reset          # clean auth DB; backend :7171, frontend :5173
```
- `--sign-in-as user:<email>` signs the browser in as a local test user, for role testing. `--sign-in-as none` shows the app's own sign-in.
- Integration tests: `npm run test:int` (from `app/`) while `serve` is running.

## Never run
`npx rayfin up`, `npx rayfin dev`, `npm run dev`. These deploy or provision a backend **in Fabric**.

## Known differences from Fabric
- rayfin-local 0.3.4 implements SDK 1.36/2.0. The scaffold uses 2.1.0, which `doctor` warns about.
- SQLite: decimals are stored as doubles, and text collation differs from MSSQL.
- Custom claims (`udf.authClaims`), `ctx.sql` and SQL connector aggregations are unsupported locally.
