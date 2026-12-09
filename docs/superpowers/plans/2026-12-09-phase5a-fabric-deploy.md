# Phase 5a: first Fabric deploy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy Fabric MDM to the dev workspace, connected to a Fabric SQL database that the app migrates itself, and prove it with a Fabric verification suite signed in through the Entra exchange.

**Architecture:** `db.ts` reads settings from Rayfin secrets (falling back to env), refreshes the SQL token before it expires, and on a deployed pool's first connect runs `migrate()` and the bootstrap-admin grant. An idempotent ops script creates the Fabric items through Fabric REST with the Rayfin CLI's cached sign-in. A new vitest project `fabric` drives the deployed app end to end.

**Tech Stack:** TypeScript, `mssql` 12, `@microsoft/fabric-user-data-functions` 2.1, Rayfin CLI 2.1, vitest 4, Fabric REST v1.

**Spec:** `docs/superpowers/specs/2026-12-09-phase5-fabric-dev-design.md`

## Global Constraints

- `mssql` `^12.6.0` in `packages/functions` and `packages/tests`; Fabric connection uses `encrypt: true` and `azure-active-directory-access-token`.
- Workspace `ca0903ad-f7e3-4c44-8efa-634aab116e5d`, item name `fabric-mdm`, SQL database `mdm`, Lakehouse `mdm_publication` (schemas enabled).
- Settings: `MDM_SQL_CONNECTION` (local only), `MDM_SQL_SERVER`, `MDM_SQL_DATABASE`, `MDM_BOOTSTRAP_ADMIN`.
- Token refresh margin: 5 minutes.
- Never run `rayfin login`/`logout`; never `--force` or `--allow-takeover` without the product owner's yes; never delete Fabric items.
- npx must run from a normal path (`C:\Users\…\app`), not a `\\?\` path.
- Local migrations stay on `npm run db:migrate`; self-migration and bootstrap run only on the token (deployed) path.

## Review Focus

- Two cold starts at once on a fresh DB: both try to migrate. Expect one to migrate, the other to wait and find nothing to do (`sp_getapplock`). Test in Task 2.
- `MDM_BOOTSTRAP_ADMIN` set while an administrator already exists (or set to a different person later): expect no new grant. Test in Task 2.
- Bootstrap email with spaces/capitals (`' Johannes.Schroeder@X.com '`): stored normalized, matches the CHECK. Test in Task 2.
- A token without a readable `exp` (opaque or malformed): treat as "refresh next call" rather than "never refresh". Test in Task 1.
- Fabric suite run with no deployment configured (CI, a fresh clone): skips, doesn't fail `npm run test:int`. Test in Task 4.

---

### Task 1: Settings, token refresh, mssql 12

**Files:**
- Create: `app/packages/functions/src/sql-token.ts`
- Modify: `app/packages/functions/src/db.ts`, `app/packages/functions/package.json`, `app/packages/tests/package.json`
- Test: `app/packages/tests/src/sql-token.test.ts`

**Interfaces:**
- Produces: `tokenExpiresAt(jwt: string): number | null` (epoch ms from the payload's `exp`, null when unreadable); `needsRefresh(expiresAt: number | null, now: number, marginMs = 300_000): boolean` (true when null or `expiresAt - now < marginMs`); `setting(ctx: SqlContext, name: string): string | undefined` exported from `db.ts`.

- [ ] **Step 1: Write failing tests** `sql-token.test.ts`: a token built as `header.base64url({exp: 2000000000}).sig` → `tokenExpiresAt` = `2_000_000_000_000`; `'garbage'` and a payload without `exp` → `null`; `needsRefresh(null, 0)` true; `needsRefresh(1_000_000, 1_000_000 - 300_001)` false; `needsRefresh(1_000_000, 1_000_000 - 299_999)` true.
- [ ] **Step 2: Run** `npx vitest run --project unit src/sql-token.test.ts` (in `packages/tests`). Expected: FAIL, module not found.
- [ ] **Step 3: Implement `sql-token.ts`.** Decode with `Buffer.from(part, 'base64url')`, `JSON.parse` in try/catch.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Rework `db.ts`.** `setting(ctx, name)` returns `(ctx.Secrets as Record<string,string|undefined> | undefined)?.[name]` when non-empty, else `process.env[name]`; read through `ctx.getSecret` only if `Secrets` isn't indexable at runtime (check the typings). The local path is unchanged. The token path keeps `{ pool, expiresAt }`; when `needsRefresh(expiresAt, Date.now())`, it builds a new pool with the current `ctx.Tokens.Sql` and closes the old one after the swap (fire-and-forget, errors ignored). Remove the "shortcut" comment.
- [ ] **Step 6: Upgrade mssql.** `npm install mssql@^12.6.0 -w rayfin-functions -w @rayfin-app/tests` (from `app/`).
- [ ] **Step 7: Verify.** `npm run typecheck` and the unit project pass. If rayfin-local is already running on :7171, also run `npm run test:int` (don't start or stop someone else's instance).
- [ ] **Step 8: Commit** `feat(functions): secrets-based settings, SQL token refresh, mssql 12`.

### Task 2: Self-migration and bootstrap admin

**Files:**
- Create: `app/packages/functions/src/bootstrap.ts`
- Modify: `app/packages/functions/src/db.ts`, `app/packages/functions/src/mdm/security-log.ts` (only if a new event kind is needed)
- Test: `app/packages/tests/src/bootstrap.int.test.ts`

**Interfaces:**
- Consumes: `migrate(db)`, `setting(ctx, name)`.
- Produces: `prepareDatabase(db: sql.ConnectionPool, bootstrapAdmin: string | undefined): Promise<{ migrated: number[]; bootstrapped: boolean }>`. It takes `sp_getapplock @Resource='mdm.prepare', @LockMode='Exclusive', @LockOwner='Session', @LockTimeout=120000` on one dedicated connection, runs `migrate`, and then, when the email is non-blank and `NOT EXISTS (role='administrator')`, inserts an administrator assignment (`grantedBy='bootstrap'`) and a SecurityLog entry of the same shape `grantAccess` writes. It always releases the lock.

- [ ] **Step 1: Write failing int tests** (owner pool `sqlAdmin()`, DB already migrated by global setup; tests run after reset, so clean up admin rows they add):
  - `prepareDatabase(db, undefined)` → `{ migrated: [], bootstrapped: false }`.
  - With no administrator row: `prepareDatabase(db, ' Boot@Example.com ')` → `bootstrapped: true`; a `boot@example.com` administrator row with `grantedBy = 'bootstrap'` exists; a SecurityLog row for it exists.
  - Called again with `'other@example.com'` → `bootstrapped: false` and no row for other@.
  - `Promise.all` of two `prepareDatabase` calls → both resolve, and the admin row count for that email is 1.
- [ ] **Step 2: Run** `npx vitest run --project int src/bootstrap.int.test.ts`. Expected: FAIL, module not found. If rayfin-local is not running, run only this file (it needs SQL, not :7171). Check how `setup.ts` behaves without :7171 first.
- [ ] **Step 3: Implement `bootstrap.ts`.** Wire it into `db.ts`: the token path calls `prepareDatabase(pool, setting(ctx,'MDM_BOOTSTRAP_ADMIN'))` once per process (a module-level promise, reset on failure) before handing out the first pool. Log the result with `console.log`.
- [ ] **Step 4: Run the tests.** Expected: PASS. Then run typecheck.
- [ ] **Step 5: Commit** `feat(functions): deployed self-migration and bootstrap administrator`.

### Task 3: Fabric setup script

**Files:**
- Create: `app/packages/functions/src/cli/fabric-setup.ts`, `app/packages/functions/src/cli/fabric-rest.ts`
- Modify: `app/package.json` (script `fabric:setup`)
- Test: `app/packages/tests/src/fabric-rest.test.ts`

**Interfaces:**
- Produces: `fabric-rest.ts`: `fabricToken(): Promise<string>` (`FABRIC_TOKEN` env, else rayfin-cli `_internal/auth` `ensureAuthenticated(undefined, { silent: true })`); `findOrCreate(token, workspaceId, kind: 'sqlDatabases' | 'lakehouses', displayName, body?): Promise<{ id: string; created: boolean }>` (GET the list, match on displayName, else POST and poll the `Location` header for 202 until it succeeds, 5-minute cap); `getItem(token, ws, kind, id): Promise<any>`; `parseArgs(argv: string[]): { workspaceId: string; shortcut: boolean }` (throws when the workspace id is missing or not a GUID).
- `fabric-setup.ts` prints `MDM_SQL_SERVER=<properties.serverFqdn>`, `MDM_SQL_DATABASE=<properties.databaseName>`, and the Lakehouse id. `--shortcut` is wired in 5b.

- [ ] **Step 1: Write failing unit tests** for `parseArgs` (`['--workspace-id', GUID]` ok; missing → throws `/workspace-id/`; `'abc'` → throws) and for `findOrCreate` with an injected `fetch` stub: existing name → `created: false` and no POST; missing → POST body `{ displayName, ...body }`; then a 202 with `Location` is polled until `{status:'Succeeded'}`. Make `fetch` injectable through an optional last parameter.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement both files.** Lakehouse body: `{ creationPayload: { enableSchemas: true } }`. Script: `"fabric:setup": "npm run -w rayfin-functions build && node packages/functions/dist/src/cli/fabric-setup.js"`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(ops): fabric:setup creates the SQL database and Lakehouse`.

### Task 4: Fabric verification suite

**Files:**
- Create: `app/packages/tests/src/fabric/client.ts`, `app/packages/tests/src/fabric/mdm.fabric.test.ts`
- Modify: `app/packages/tests/vitest.config.ts`, `app/packages/tests/package.json` (dependency `@microsoft/rayfin-auth-provider-fabric`, script `test:fabric`), `app/package.json` (`test:fabric`), `app/packages/tests/src/contract.test.ts` only if it scans the test directory

**Interfaces:**
- Produces: `fabricTarget(): { apiUrl: string; publishableKey: string } | null` (env `MDM_FABRIC_API_URL`/`MDM_FABRIC_PUBLISHABLE_KEY`, else the active deployment in `app/rayfin/.deployments.json`; inspect the file's shape after Task 5's deploy); `signInFabric(): Promise<TestClient>` (Entra token from `MDM_ENTRA_TOKEN` or the rayfin-cli cache with scope `https://analysis.windows.net/powerbi/api/Item.Execute.All`, then `signInWithEntraToken`); `fabricEnabled: boolean`.
- vitest project `fabric`: `include: ['src/fabric/**/*.fabric.test.ts']`, `fileParallelism: false`, `testTimeout: 120_000`. The `unit` project must not pick these files up; its include is `*.test.ts`, so exclude `src/fabric/**`.

- [ ] **Step 1: Write the suite** (`describe.skipIf(!fabricEnabled)`), one model `F${Date.now().toString(36)}` per run, in order:
  1. sign-in works and `getCatalog` returns my bootstrap administrator assignment;
  2. create a model, entity `Item`, attributes text(50) `color`, decimal(38,10) `price`, int `qty`, date `since`, bool `active`, reference to entity `Group`;
  3. create a member; read it back; `price` `'1234567890123456789012345678.0123456789'` round-trips exactly; a 51-char `color` → field error;
  4. update with a stale version → conflict error; update right → version 2; `memberHistory` has 2 entries;
  5. `queryMembers` with a filter, sort and `pageSize: 2` over 3 members → 2 pages via cursor;
  6. `updateMembers` batch of 2;
  7. `setEditMode('approval')`, `submitChangeRequest`, `decideChangeRequest` approve by self → refused; `withdrawChangeRequest` ok; back to direct;
  8. `rollbackMember` to version 1;
  9. `previewImport` + `importMembers` of 2 rows;
  10. `saveDuplicateRule` on `color` exact, then `findDuplicates` finds the match;
  11. `grantAccess` readonly to `fabric-probe@example.com` on the model, `listAccess` shows it, `revokeAccess`; `listSecurityLog` contains both.
  Use the exact Function names and input shapes from `MdmFunctionsSchema` and the int tests.
- [ ] **Step 2: Run** `npm run test:fabric` before deploying. Expected: every test skipped (no target), exit 0. Run `npm run test:int` (or the unit project) to confirm unit isn't affected.
- [ ] **Step 3: Commit** `test(fabric): verification suite through the Entra exchange`.

### Task 5: Deploy to dev and verify

No code tests. Each step's check is listed. Stop and ask the coordinator on any takeover, force or capacity prompt.

- [ ] **Step 1:** `npx rayfin login status` shows the demo account.
- [ ] **Step 2:** `npm run fabric:setup -- --workspace-id ca0903ad-f7e3-4c44-8efa-634aab116e5d` prints server, database and lakehouse id. Running it again shows `created: false`.
- [ ] **Step 3:** `npx rayfin up --dry-run --workspace-id ca0903ad-… --item-name fabric-mdm`, then the same without `--dry-run`. Expected: deploy succeeds and `.deployments.json` is written.
- [ ] **Step 4:** `rayfin secret set MDM_SQL_SERVER --stdin` (and `MDM_SQL_DATABASE`, `MDM_BOOTSTRAP_ADMIN`). Commit the regenerated `rayfin.yml` and `secrets.generated.ts`. Redeploy if the CLI says secrets need it.
- [ ] **Step 5:** `npm run test:fabric`. Expected: all green. On failure use systematic-debugging (function logs: `rayfin` logs command, or the Fabric monitoring hub).
- [ ] **Step 6:** Open the app hosting URL. The catalog loads, signed in through SSO.
- [ ] **Step 7: Commit** `chore(deploy): phase 5a dev deployment settings`.

### Task 6: Docs

**Files:** Create `docs/deploy.md` (environment procedure, B-30). Modify `docs/dev-setup.md` (remove "never rayfin up", add the deployed grants reality), `docs/api.md` (B-24/25 verified, the Fabric invoke URL shape), `README.md` and `PRODUCT.md` (roadmap 5a), and the main spec §6 B-24/25/B-30 status.

- [ ] **Step 1:** Write it. Include the mirroring caveat: OneLake ignores SQL permissions, so sensitive attributes in entity tables are readable to anyone with workspace or SQL-DB item access.
- [ ] **Step 2: Commit** `docs: phase 5a deploy procedure and status`.
