# Phase 5b: publication to the Lakehouse Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An administrator publishes an entity. That writes an append-only release snapshot into `pub.[<model>_<entity>]`, which Fabric mirrors into OneLake and a Lakehouse schema shortcut exposes (B-26).

**Architecture:** Migration 7 adds schema `pub` and `mdm.Release`. A new Functions module `publication-functions.ts` creates or extends the snapshot table from entity metadata and fills it with one `INSERT … SELECT`. The UI adds Publish and a release list to the entity workspace. `fabric:setup --shortcut` links the Lakehouse to the mirrored `pub` folder.

**Tech Stack:** as 5a, plus React and the `@/ui` kit in the frontend.

**Spec:** `docs/superpowers/specs/2026-12-09-phase5-fabric-dev-design.md` (§5b)

## Global Constraints

- Snapshot columns, in order: `releaseNumber int NOT NULL`, `publishedAt datetime2(3) NOT NULL`, `code nvarchar(100) NOT NULL`, `name nvarchar(200) NULL`, `version int NOT NULL`, `modifiedAt datetime2(3) NOT NULL`, then each non-sensitive attribute in `displayOrder` with `columnType(toField(a))`, nullable. PK `(releaseNumber, code)`. No json/xml/rowversion types.
- Only `status = 'active'` members. Sensitive attributes are never published.
- Table name `<model>_<entity>`; the combined length must be ≤ 128.
- `publishEntity` requires the model or entity administrator (`context(ctx, m, e, 'admin')`); `listReleases` requires read.
- Never edit migrations 1–6.
- `pub` is a reserved schema: no model can be coded `pub`.

## Review Focus

- An attribute added after release 1, then publish again: the old rows read NULL and the new column holds values. Test in Task 2.
- An attribute turned sensitive after it was published: the column stays, but new releases write NULL into it and no value leaks. Test in Task 2.
- Two publishes at once: release numbers 1 and 2, never a duplicate (`UPDLOCK, HOLDLOCK`). Test in Task 2.
- Entity with zero active members: publishing gives release with `memberCount 0`, not an error. Test in Task 2.
- A non-admin (steward) publishes: refused, and no table or release row is created. Test in Task 2.

---

### Task 1: Migration 7, reserved schema, contract

**Files:**
- Modify: `app/packages/functions/src/migrations/index.ts` (version 7), `app/packages/functions/src/query.ts` (`RESERVED_SCHEMAS` adds `pub`), `app/packages/shared/src/mdm.ts`
- Test: `app/packages/tests/src/migrate.int.test.ts`, `app/packages/tests/src/query.test.ts`

**Interfaces:**
- Produces: `ReleaseDto = { number: number; publishedBy: string; publishedAt: string; memberCount: number; note: string | null; table: string }`. In `MdmFunctionsSchema`: `publishEntity: { input: { input: EntityRef & { note?: string } }; output: Result<ReleaseDto> }` and `listReleases: { input: { input: EntityRef }; output: ReleaseDto[] }`.
- Migration 7 batches: `IF SCHEMA_ID('pub') IS NULL EXEC('CREATE SCHEMA pub AUTHORIZATION dbo')`, plus `CREATE TABLE mdm.Release (id uniqueidentifier DEFAULT NEWSEQUENTIALID() PK, modelCode nvarchar(64) NOT NULL, entityCode nvarchar(64) NOT NULL, number int NOT NULL, publishedBy nvarchar(254) NOT NULL, publishedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(), memberCount int NOT NULL, note nvarchar(500) NULL, CONSTRAINT UQ_Release UNIQUE (modelCode, entityCode, number))`.

- [ ] **Step 1: Failing tests.** In query.test, `schemaIdent('PUB')` throws `/Reserved/`. In migrate.int, `SCHEMA_ID('pub')` and `OBJECT_ID('mdm.Release')` are not null.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `applyAppGrants` already grants `ALTER, CONTROL` on non-mdm schemas, so `pub` is covered. Verify with `npm run db:migrate` and a privilege int test: the app login can `CREATE TABLE pub.x` and drop it.
- [ ] **Step 4: Run the tests.** Expected: PASS. The 4c contract test now fails, because the two Functions aren't documented; Task 2 fixes that.
- [ ] **Step 5: Commit** `feat(db): migration 7 publication schema and releases`.

### Task 2: publishEntity / listReleases

**Files:**
- Create: `app/packages/functions/src/mdm/publication.ts` (pure: `publicationColumns`, `publicationTableName`), `app/packages/functions/src/mdm/publication-functions.ts`
- Modify: `app/packages/functions/src/function_app.ts`, `docs/api.md` (Publication section)
- Test: `app/packages/tests/src/publication.test.ts`, `app/packages/tests/src/publication.int.test.ts`

**Interfaces:**
- Produces: `publicationTableName(model: string, entity: string): string` (returns `[pub].[m_e]`, throws `/too long/` when > 128 characters); `publicationColumns(attrs: AttributeDto[]): { code: string; type: string }[]` (non-sensitive attributes in displayOrder, type via `columnType(toField(a))`).
- `publishEntity`, in `inTx`:
  1. `number = ISNULL(MAX(number),0)+1 FROM mdm.Release WITH (UPDLOCK, HOLDLOCK)`;
  2. create the table if it is missing;
  3. `ALTER TABLE ADD` for each missing column (`sys.columns` lookup);
  4. `INSERT INTO pub.[t] (fixed + current cols) SELECT @n, @at, code, name, version, modifiedAt, <cols> FROM [m].[e] WHERE status='active'`;
  5. insert into `mdm.Release`.
  `@at` = one `SYSUTCDATETIME()` captured first. Returns `ReleaseDto` with `table: 'pub.m_e'`.

- [ ] **Step 1: Failing unit tests.** Table-name bracket form; 65 + 64 characters → throws; a sensitive attribute is excluded; order follows displayOrder; a decimal(38,10) attribute → `decimal(38,10)`.
- [ ] **Step 2: Failing int tests** (as admin via `signInAs`, model `PUB1`):
  - publish with 2 active, 1 draft and 1 retired member → release 1, `memberCount 2`, and `pub.PUB1_Item` has 2 rows with `releaseNumber 1`;
  - no sensitive column in `sys.columns`;
  - add an attribute and publish → release 2; release 1 rows have NULL in the new column;
  - mark `color` sensitive and publish → release 3 rows have NULL `color`;
  - two concurrent publishes → numbers distinct;
  - an empty entity → `memberCount 0`;
  - a steward → refused, and no `mdm.Release` row;
  - `listReleases` returns newest first.
- [ ] **Step 3: Run them.** Expected: FAIL.
- [ ] **Step 4: Implement** both files, import the module in `function_app.ts`, and document both Functions in `docs/api.md`.
- [ ] **Step 5: Run** unit + int + `npm run typecheck`. Expected: PASS, including the contract test.
- [ ] **Step 6: Commit** `feat(functions): publish entity releases to the pub schema (B-26)`.

### Task 3: Publish UI

**Files:** Modify `app/packages/frontend/src/mdm/EntityWorkspace.tsx`; create `app/packages/frontend/src/mdm/ReleasePanel.tsx` and its test beside the existing frontend tests (follow their pattern and DESIGN.md).

- [ ] **Step 1: Failing component test.** An admin sees a "Publish" button. Clicking it shows the confirm with a note field. Confirming calls `publishEntity` with `{ modelCode, entityCode, note }` and then shows "Release 1 published · 2 members". A non-admin sees no button but does see the release list.
- [ ] **Step 2: Implement.** Errors show through the existing error pattern.
- [ ] **Step 3: Run** `npm run test`, `npm run lint`, `npm run build`. Expected: PASS.
- [ ] **Step 4: Commit** `feat(frontend): publish entity and release list`.

### Task 4: Lakehouse shortcut, deploy, verify

**Files:** Modify `app/packages/functions/src/cli/fabric-setup.ts` (`--shortcut`), `app/packages/functions/src/cli/fabric-rest.ts` (`ensureShortcut`), `app/packages/tests/src/fabric/mdm.fabric.test.ts`, test `fabric-rest.test.ts`.

**Interfaces:** `ensureShortcut(token, ws, lakehouseId, { name: 'mdm_pub', path: 'Tables', target: { oneLake: { workspaceId: ws, itemId: sqlDbId, path: 'Tables/pub' } } }, fetchImpl?)`. It GETs `/workspaces/{ws}/items/{lh}/shortcuts/Tables/mdm_pub`; on 404 it POSTs `/items/{lh}/shortcuts`; it never uses `shortcutConflictPolicy` overwrite.

- [ ] **Step 1: Failing unit test.** With an existing shortcut there's no POST; with a missing one the POST carries that body.
- [ ] **Step 2: Implement.** Run unit tests. Expected: PASS.
- [ ] **Step 3: Extend the Fabric suite.** `publishEntity` → release 1 with the expected count, and `listReleases` returns it. Then poll, with up to 10 minutes for mirroring, the Lakehouse table list (`GET /workspaces/{ws}/lakehouses/{lh}/tables`, or the OneLake DFS listing of `Tables/mdm_pub` when the API refuses schema-enabled lakehouses) until `<model>_Item` appears.
- [ ] **Step 4:** Redeploy (`npx rayfin up --workspace-id … --item-name fabric-mdm`), then `npm run fabric:setup -- --workspace-id … --shortcut`, then `npm run test:fabric`. Expected: all green and the table is visible in the Lakehouse.
- [ ] **Step 5: Docs.** `docs/deploy.md` (shortcut step), PRODUCT.md and README roadmap (phase 5 ✅), and the main spec §5.5/§6 B-26 and §8a (tables, not views).
- [ ] **Step 6: Commit** `feat(ops): Lakehouse shortcut and phase 5 verification`.
