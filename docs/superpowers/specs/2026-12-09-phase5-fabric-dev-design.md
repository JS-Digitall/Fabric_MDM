# Phase 5: Fabric dev workspace (design)

Requirements: B-26 (publication to Lakehouse/Warehouse), B-30 (environment separation). Also closes the 🟡 on B-24/25: the Entra token exchange is verified on a real deploy. Phase 5 of the roadmap in the [overall design](2026-12-06-fabric-mdm-design.md) §8.

Status: written in autopilot (the product owner was not present). Calls marked *(builder call)* are the agent's and can be corrected.

## Intent

Until now everything ran on rayfin-local and a local SQL Server. Phase 5 is the first time the app runs on Microsoft Fabric. It has to prove three things:

1. The same code runs on Fabric: Functions reach a Fabric SQL database as the app identity, and the MDM rules behave the same.
2. Approved master data reaches the Lakehouse for downstream analytics (B-26).
3. A second environment (test, prod) is just another `rayfin up` with its own workspace and settings (B-30).

Target (from the product owner): workspace **Fabric Apps** `ca0903ad-f7e3-4c44-8efa-634aab116e5d` in the demo tenant `8eb1873b-…`, deployed with the demo account `Johannes.Schroeder@digitalworkplacesales.onmicrosoft.com`. Recon on 2026-12-09: the workspace is empty, F2 capacity `esgfabric` (West Europe) is already assigned, so no capacity decision is needed.

## Goals, non-goals, anti-goals

Goals
- `rayfin up` deploys the app (frontend, Functions, auth settings) to the dev workspace. The app opens from Fabric and from its hosting URL.
- A Fabric SQL database `mdm` in the same workspace holds the MDM data. The deployed app creates and upgrades its `mdm` schema itself.
- Publishing an entity writes an immutable release snapshot that appears as a Delta table in a Lakehouse.
- A Fabric verification suite runs against the deployed app, signed in through the Entra token exchange, and covers every Function family.
- Docs: how to deploy to dev, then to another environment (`docs/deploy.md`), updates to `docs/dev-setup.md`, `docs/api.md`, README and PRODUCT roadmap.

Non-goals
- Production deployment. B-30 is shown with one real environment plus a documented, repeatable procedure for the next.
- Configuration promotion between environments (B-31, phase 6).
- Scheduled publication, retention (B-18) and backups (B-27): phase 6.
- A Warehouse target. B-26 says Lakehouse *or* Warehouse; the Lakehouse is enough, and a Warehouse can read the same OneLake tables.

Anti-goals
- Any Fabric-only code path that cannot also run locally, except the connection token and the Lakehouse shortcut. Publication itself must run and be tested on local SQL Server.
- Publishing sensitive attributes or pending (unapproved) values to the Lakehouse. Lakehouse readers are governed by Fabric workspace roles, not by MDM roles.
- Destructive actions in the workspace without the product owner's yes (`--force`, `--allow-takeover`, deleting items).

## Constraints (verified 2026-12-09)

| Constraint | Source | Consequence |
|---|---|---|
| Deployed Functions' app identity is the **owner of the Fabric app item** (the deploying user) | rayfin-guide *Functions → Application authentication* | The Functions connect to the SQL DB as the owner, who created it and is its `db_owner`. The least-privilege grants of phase 2 do not apply on Fabric (already accepted in the overall design §5.3) |
| The CLI's cached sign-in gives delegated Fabric tokens with `Item.Execute.All` (audiences `api.fabric.microsoft.com` and `analysis.windows.net/powerbi/api`), but **no SQL-audience token** without new consent | probe on this machine | We cannot run migrations from a laptop against the Fabric SQL DB. The deployed app must migrate itself. The Entra exchange can be tested from Node |
| `mssql` must be `^12.6.0` (tedious ≥ 19.2.2); older tedious gives "socket hang up" against Fabric endpoints. `encrypt: true` | rayfin-guide *Add a Fabric resource* | Upgrade `mssql` from 11 to 12 |
| Fabric SQL databases mirror **every table** to OneLake as Delta automatically. Views are not mirrored. Tables need no CCI, no json/vector or rowversion columns; datetime2(7) loses the 7th digit | Learn *Limitations of Mirroring for SQL database* | Publication must be **tables**, not the "published views" the overall design §5.5 sketched. Use `datetime2(3)` |
| Mirroring does not carry SQL permissions, RLS or masking into OneLake | same | Anyone with read on the SQL DB item in OneLake sees every column, including sensitive ones. End users get no role on the workspace (documented) |
| Secrets: `ctx.Secrets.<NAME>`, set with `rayfin secret set` after the first deploy; fallback to `process.env` | rayfin-guide *Secrets* | SQL server and database name come from secrets on Fabric and from env locally |
| Password sign-in is local only; deployed apps use Fabric SSO and the Entra exchange | rayfin-guide *Deploy* | The multi-user integration suite (`signInAs` with passwords, direct SQL reset) cannot run on Fabric |
| One Entra user in the demo tenant is available to us | product owner ("a separate account") | Role-by-role tests on Fabric would need more Entra accounts. See Assumptions |
| `.deployments.json` and `rayfin/.env` are git-ignored, per developer | `app/.gitignore` | Environment coordinates are recorded in docs, not in git |

## Approaches

### Publication (B-26) — picked: A *(builder call)*

| | A. Snapshot tables in the SQL DB, mirrored, Lakehouse shortcut **(picked)** | B. Functions write Delta files to the Lakehouse | C. Fabric pipeline / notebook copies SQL DB → Lakehouse |
|---|---|---|---|
| How | `publishEntity` copies active members into `pub.[<model>_<entity>]` with one `INSERT … SELECT`. Fabric mirrors the table to OneLake. A schema shortcut in the Lakehouse points at the mirrored `pub` folder | Write Parquet + Delta log through OneLake DFS (`ctx.Tokens.Storage`) | Publishing marks a release; a pipeline picks it up |
| Testable locally | Yes, everything but mirroring and the shortcut | No | No |
| New moving parts | One shortcut, created once | A Delta writer in Node.js, log concurrency, schema evolution | Pipeline item, scheduling, monitoring |
| Latency to Lakehouse | Mirroring lag (seconds to minutes) | Immediate | Pipeline schedule |

B means maintaining our own Delta writer; C adds the scheduler the design avoids until phase 6. A uses what Fabric already does (the overall design §5.5 counted on mirroring) and keeps the publish logic in plain T-SQL.

### Verifying on Fabric — picked: A *(builder call)*

| | A. A Fabric verification suite through the Entra exchange **(picked)** | B. Run the existing integration suite against Fabric |
|---|---|---|
| How | New vitest project `fabric`: one real user, signed in with `signInWithEntraToken`, walks every Function family end to end on its own throw-away model | Make `signInAs` and the DB reset backend-agnostic |
| Needs | The CLI's cached delegated token (no new consent) | Several Entra test users with passwords, SQL admin access from the laptop |

B is blocked by both constraints above. A proves the code paths that differ on Fabric (connection, token, migrations, MSSQL behaviour, the exchange). The role matrix stays proven by the unchanged local suite, which runs on SQL Server too, so MSSQL behaviour is the same. The overall design's exit criterion "same test suite green on Fabric" is therefore read as: **unit + integration suites green locally against SQL Server, and the Fabric suite green against the deployed app** *(builder call; see Assumptions)*.

## Design

Split into two sub-phases, each mergeable on its own.

### 5a — first deploy and verification

**Database connection (`db.ts`).**
- Settings come from `setting(ctx, name)`: `ctx.Secrets[name]` when the host delivers it, else `process.env[name]`. Names: `MDM_SQL_CONNECTION` (local only), `MDM_SQL_SERVER`, `MDM_SQL_DATABASE`, `MDM_BOOTSTRAP_ADMIN`.
- Token refresh (phase 0 carry-over 6): the token pool remembers the token's `exp`. When fewer than 5 minutes remain, the next call builds a new pool with the invocation's fresh `ctx.Tokens.Sql` and closes the old one. Pure helper `tokenExpiresAt(jwt)` is unit-tested.
- `mssql` upgraded to `^12.6.0` in functions and tests.

**Self-migration and bootstrap admin (deployed only).** On the first connection of a token pool:
1. `migrate(db)` runs, exactly the migrations used locally (the app identity is `db_owner`). Serialized with `sp_getapplock` so concurrent cold starts don't race.
2. If `MDM_BOOTSTRAP_ADMIN` is set and **no administrator exists**, that email is granted `administrator` (granted by `bootstrap`, written to `mdm.SecurityLog`). Once any administrator exists, the setting does nothing.
Locally neither runs: the app login can't migrate, and `db:migrate` stays the local path.

**Fabric setup script** `app/packages/functions/src/cli/fabric-setup.ts` (`npm run fabric:setup -- --workspace-id <id>`): idempotent, uses the Rayfin CLI's cached sign-in through Fabric REST:
- creates (or finds) the SQL database `mdm` and the Lakehouse `mdm_publication` (schemas enabled), waiting for provisioning;
- prints the SQL server FQDN and database name to put into secrets;
- `--shortcut` (5b) creates the Lakehouse schema shortcut `mdm_pub` → SQL DB `Tables/pub`.
It never deletes or overwrites items.

**Deploy (dev).**
1. `npm run fabric:setup -- --workspace-id ca0903ad-…`
2. `npx rayfin up --workspace-id ca0903ad-… --item-name fabric-mdm` (dry run first).
3. `npx rayfin secret set MDM_SQL_SERVER --stdin`, `MDM_SQL_DATABASE`, `MDM_BOOTSTRAP_ADMIN` (= the demo account). The CLI records the names in `rayfin.yml` (committed) and regenerates `secrets.generated.ts` (committed).

**Fabric verification suite** (`packages/tests/src/fabric/*.fabric.test.ts`, vitest project `fabric`, run with `npm run test:fabric`):
- Reads `apiUrl` and `publishableKey` from `rayfin/.deployments.json` (active deployment) or `MDM_FABRIC_API_URL` / `MDM_FABRIC_PUBLISHABLE_KEY`.
- Gets a delegated Entra token from the Rayfin CLI cache (or `MDM_ENTRA_TOKEN`) and signs in with `signInWithEntraToken`. **This is the B-24/25 check.**
- Never resets the database. Each run creates its own model `F<timestamp>` and leaves it (models cannot be deleted; documented).
- Covers: catalog (model, entity, attributes of every type, scope attrs), members (create, query with filter/sort/keyset paging, update with conflict, decimal 38-digit round-trip, too-long text rejected, status lifecycle, history), batch update, change requests (switch to approval, submit, **self-approval refused**, withdraw), rollback, import preview + import, duplicates (rule + findDuplicates), security (grant/list/revoke a role for a second email, field access, security log), and — in 5b — publication.
- Skips (not fails) when no deployment is configured, so `npm run test:int` users are not affected.

### 5b — publication (B-26)

**Data model** (migration 7):
- Schema `pub`, owned by `dbo`. Local app grants: `CREATE TABLE` (already) plus `ALTER, SELECT, INSERT` on `SCHEMA::pub`.
- `mdm.Release (id uniqueidentifier PK, modelCode, entityCode, number int, publishedBy nvarchar(254), publishedAt datetime2(3), memberCount int, note nvarchar(500) NULL, UNIQUE (modelCode, entityCode, number))`.

**Publication table** `pub.[<model>_<entity>]`, one per entity, **append-only**: every release adds its full snapshot of active members.
- Columns: `releaseNumber int`, `publishedAt datetime2(3)`, `code nvarchar(…)`, `name`, `version int`, `modifiedAt datetime2(3)`, then one column per published attribute. PK `(releaseNumber, code)` (mirroring-friendly).
- Attribute columns keep their SQL type (`nvarchar(n)`, `decimal(p,s)`, `int`, `date`, `bit`). Reference attributes are published as the referenced member's **code** (`nvarchar(64)`), not the internal id. Downstream joins on codes, matching the cross-environment identity rule (§5.3).
- **Sensitive attributes are not published** *(builder call)*. Retired/inactive/draft/blocked members are not in the snapshot (active only, §8a).
- Schema evolution: on publish, attributes missing from the table are added as nullable columns (older releases read NULL). Attributes are never dropped from the table.
- Name length: `model_entity` must fit 128 characters; otherwise publish fails with a clear message *(builder call)*.

**Functions**
- `publishEntity({ modelCode, entityCode, note? }) → Result<ReleaseDto>`: model or entity administrator only. In one transaction: next release number (`UPDLOCK`), create/extend table, `INSERT … SELECT` from the entity table (one statement, so 100k rows stay inside the 240 s limit), insert `mdm.Release`. Pending change requests are not included (the entity table holds only approved values).
- `listReleases({ modelCode, entityCode }) → ReleaseDto[]`: anyone with a role on the entity, newest first.
- `ReleaseDto = { number, publishedBy, publishedAt, memberCount, note, table }`.
- Added to `MdmFunctionsSchema` and `docs/api.md` (the 4c contract test enforces it).

**UI.** In the entity workspace, administrators get a **Publish** action: an inline confirm with an optional note, then the new release number and member count. A small "Releases" list (number, who, when, members, note) shows the last releases. Follows DESIGN.md (Title Block) and the existing `@/ui` kit.

**Lakehouse.** `fabric:setup --shortcut` creates, once, in Lakehouse `mdm_publication` (schemas enabled) a schema shortcut `mdm_pub` to the SQL DB's mirrored `Tables/pub`. Every publication table then shows up as `mdm_publication.mdm_pub.<model>_<entity>` without further setup. Verified by listing the Lakehouse tables through Fabric REST / OneLake after a Fabric-suite publish.

### B-30 — environments

- One Fabric workspace per environment, one `rayfin up --workspace-id` each; `.deployments.json` keeps each target and `rayfin up --env-file <name>` selects one. Each environment has its own SQL DB, Lakehouse and secrets.
- `docs/deploy.md` gives the full procedure (setup script, deploy, secrets, first admin, verification suite, publication shortcut) so test and prod repeat dev.

## Assumptions *(record; product owner to confirm)*

1. **Exit criterion reading.** "Same test suite green on Fabric" = unit and integration suites green locally on SQL Server **plus** the new Fabric suite green against the deployed app. The full role matrix on Fabric needs extra Entra test accounts in the demo tenant; when they exist, the Fabric suite can add role checks.
2. **New items, no choice needed.** The workspace was empty, so the agent creates SQL database `mdm` and Lakehouse `mdm_publication` there. Nothing existing is touched.
3. **Item name** `fabric-mdm` (the project id).
4. **Bootstrap admin** is the deploying demo account.
5. **Sensitive attributes are excluded** from publication. An "include in publication" switch can come later.
6. **Releases are per entity**, not per model. A model-wide release is a loop in the UI later if wanted.
7. **Owner = app identity.** The deploying account owns the app item and therefore every row in the MDM DB. Ops docs (phase 6) cover handing ownership to a service account.
8. **No production deploy** in this phase.

Findings from the 5a deploy (2026-12-09):
- **Capacity.** On F2 the Functions host timed out reading secrets (>10 s). The product owner moved the workspace to a larger capacity; after that the deploy was healthy. Documented as a prerequisite in `docs/deploy.md`.
- **No database principal.** The item owner is `db_owner` but has no user in the database, so entity schemas are owned by `dbo` when `USER_NAME()` is not a principal.
- **Masked errors.** Fabric returns every thrown Function error as a generic `InternalError`. The reason is only in telemetry (kept enabled). Refusals such as self-approval therefore show as a generic error in the UI on Fabric. Mapping refusals to Results is a candidate for phase 6.

## Left to the builder
- Exact UI placement of Publish and the release list within the entity workspace.
- Polling/timeouts in the setup script and the Fabric suite.
- How the Fabric suite checks the Lakehouse (REST table list vs. OneLake folder listing).

## 5b findings (2026-12-09)
- The Rayfin CLI sign-in carries Fabric item scopes (`Item.ReadWrite.All` and others) but no OneLake scopes. The shortcuts API answers 403 `InsufficientScopes`, and OneLake DFS rejects the Fabric audience. So `--shortcut` merges the shortcut into the Lakehouse item definition (`shortcuts.metadata.json` via get/updateDefinition) and keeps any other shortcut.
- The Lakehouse table API refuses schema-enabled lakehouses (`UnsupportedOperationForSchemasEnabledLakehouse`). The Fabric suite instead reads the table list from the Lakehouse SQL endpoint's `refreshMetadata`.
- Mirroring is quick: `mdm_pub.<model>_Item` was listed about a minute after the publish. The Fabric suite is 13/13 green.
- UI placement: a "Releases" dialog button in the member list toolbar, next to Export.

- Final review fixes: `releaseNumber` and `publishedAt` are reserved attribute codes (they are publication columns). Codes may contain `_`, so two model/entity pairs can map to the same `pub.<model>_<entity>` table; `publishEntity` refuses the second pair with a `conflict` on `entityCode` instead of mixing their rows.
