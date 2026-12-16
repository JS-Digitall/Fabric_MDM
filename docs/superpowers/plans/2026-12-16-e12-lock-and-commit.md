# E12 Lock and Commit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Model administrators lock a whole model, fix its data while everyone else is held off, and commit it as one numbered model version (a release of every entity and hierarchy), which reopens the model.

**Architecture:** Lock columns on `mdm.Model`. A guard `assertOpen` runs first in every member-write transaction and returns a branded `Open` token that `insertMember`/`writeUpdate` require, so a write path cannot forget it. `commitModel` checks preconditions, then publishes every entity and hierarchy through tx-capable publish helpers, records `mdm.ModelVersion` and `pub.ModelVersion`, and unlocks, all in one transaction.

**Tech Stack:** TypeScript (ESM), mssql, Rayfin Functions, React 19, vitest.

**Spec:** [docs/superpowers/specs/2026-12-16-e12-lock-and-commit-design.md](../specs/2026-12-16-e12-lock-and-commit-design.md)

## Global Constraints

- "Model administrator" = model-wide administrator assignment, checked with `canManage(adminReach(caller), model, null)` (as E10's hierarchy-functions.ts does); entity-only administrators are not model administrators.
- Refusal while locked: `Refusal` with `fe(null, 'locked', 'Model {model} is locked by {by} since {at}', { model, by, at })` (at = ISO string). A refused write is not security-logged.
- Lock order: model row first (`assertOpen` is the first statement of every member-write transaction, taking `UPDLOCK, HOLDLOCK` on the `mdm.Model` row), then member rows, then release rows. `lockModel`/`unlockModel`/`commitModel` take the model row lock themselves and never call `assertOpen`. Standalone `publishEntity`/`publishHierarchy` never take the model row lock.
- Not guarded: reads, `validateMembers`, catalog design Functions, standalone publication, retention.
- Commit preconditions (all checked before anything is written; all errors returned together, one `fe` per entity/hierarchy, field = the entity or hierarchy code): model locked (`'Lock the model before committing'`); every entity: no non-retired member with `validationStatus = 'warnings'` (`'{entity}: {n} members with warnings'`); each entity with ≥1 enabled business rule and ≥1 non-retired member: no `notValidated` member (`'{entity}: {n} members not validated'`) and not (`rulesValidatedAt` null or `rulesChangedAt > rulesValidatedAt`) (`'{entity}: rules changed since the last validate all'`); every hierarchy publishable (no sensitive step attribute) and no `pub` table name held by another object.
- Commit writes, in order, in one transaction: `mdm.ModelVersion` row; a release of every entity (empty ones too) in code order, then every hierarchy in code order, each with `modelVersion` set and its usual release event; `pub.ModelVersion` rows; unlock; security log `commit`; outbox `model.committed` (version = version number).
- Releases with a non-null `modelVersion` are never pruned by the `releases` retention policy.
- Functions import only types from `@rayfin-app/shared`. Repo is LF; never rewrite unrelated lines. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Commands from `app/`: unit `npx vitest run --project unit -r packages/tests <file>`; int (rayfin-local + local SQL running, nothing else on the DB concurrently) `npx vitest run --project int -r packages/tests <file>`; frontend `npm test`; `npm run typecheck`. Functions schema types in `functions/src/types.ts` are edited by hand alongside `MdmFunctionsSchema` in shared.

## Review Focus

1. **A steward's grid "Save all" started just before an admin locks**: each row either saved before the lock or refused as locked; none saved after. Test in Task 2 (two connections).
2. **An open change request approved by a non-admin approver while locked**: refused; the request stays open and can be approved after unlock. Test in Task 2.
3. **Commit refused**: nothing written (no releases, no version), model still locked, all reasons listed at once. Test in Task 3.
4. **A publish error in the middle of a commit** (e.g. a pub table that cannot be created): whole commit rolled back, model still locked. Test in Task 3 (force by pre-creating a conflicting table).
5. **Release retention after commits**: versioned releases survive, unversioned old ones are pruned. Test in Task 3.

---

### Task 1: Lock state

**Files:**
- Modify: `app/packages/functions/src/migrations/index.ts` (version 18), `app/packages/functions/src/mdm/catalog.ts` (load lock columns into `CatalogModel`), `app/packages/functions/src/mdm/catalog-functions.ts` (`ModelDto.lock` in `getCatalog`/`createModel`), both schema maps, `app/packages/shared/src/mdm.ts`
- Create: `app/packages/functions/src/mdm/lock-functions.ts` (registered like `hierarchy-functions.ts`)
- Modify: `docs/api.md`
- Test: `app/packages/tests/src/lock.int.test.ts`

**Interfaces:**
- Produces: `ModelDto.lock: ModelLock | null` with `ModelLock { by: string; at: string; note: string | null }`; Functions `lockModel({ modelCode, note? }) → Result<ModelLock>`, `unlockModel({ modelCode }) → Result<null>` (security-log `lock` / `unlock`; outbox `model.locked` / `model.unlocked` with modelCode, entityCode `''` or the CHECK-compatible value you choose and document, actor).
- Migration 18: `mdm.Model` + `lockedBy nvarchar(254) NULL, lockedAt datetime2(3) NULL, lockNote nvarchar(500) NULL`; `mdm.ModelVersion (modelCode nvarchar(64), number int, label nvarchar(200) NULL, committedBy nvarchar(254), committedAt datetime2(3), PRIMARY KEY (modelCode, number))`; `mdm.Release` and `mdm.HierarchyRelease` + `modelVersion int NULL`; `pub.ModelVersion (modelCode nvarchar(64), versionNumber int, label nvarchar(200) NULL, committedBy nvarchar(254), committedAt datetime2(3), kind nvarchar(10), code nvarchar(64), releaseNumber int, PRIMARY KEY (modelCode, versionNumber, kind, code))`; outbox kind CHECK + `'model.locked','model.unlocked','model.committed'` (and `OutboxKind`); `CK_SecurityLog_action` + `'lock','unlock','commit'`.

- [ ] **Step 1: Write failing int tests:** model admin locks with a note → `getCatalog` shows `lock` with by/at/note for every reader; locking again → field error `locked`-style refusal (`invalid`, "already locked"); unlock → `lock` null; unlock an open model → refused; an entity-only admin and a steward get Forbidden for both; one security-log row and one outbox row per lock/unlock.
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project int -r packages/tests src/lock.int.test.ts`
- [ ] **Step 3: Implement** (lock/unlock take `UPDLOCK, HOLDLOCK` on the model row).
- [ ] **Step 4: Run, expect PASS**; whole int project green; typecheck.
- [ ] **Step 5: Commit** `feat(lock): lock and unlock a model`

### Task 2: Write guard on every path

**Files:**
- Modify: `app/packages/functions/src/mdm/member-core.ts` (`assertOpen`, `Open` brand; `insertMember` and `writeUpdate` take `open: Open` as their first parameter after `tx`), `member-functions.ts` (`createMember`, `directUpdate` — covers `updateMember`, `updateMembers`, `setMemberStatus`), `import-functions.ts` (`importMembers` transaction), `change-request-functions.ts` (`submitOne`, `updateChangeRequest`, decide/`apply`, `rollbackMember`)
- Modify: `docs/api.md` (refusal code `locked`)
- Test: `app/packages/tests/src/lock-guard.int.test.ts`

**Interfaces:**
- Consumes: lock columns (Task 1).
- Produces: `type Open = { readonly __open: unique symbol }` (or equivalent brand); `assertOpen(tx: sql.Transaction, modelCode: string, caller: CallerRoles): Promise<Open>` — first statement of each write transaction; returns the token when the model is open or the caller is a model administrator, else throws the locked `Refusal`.

- [ ] **Step 1: Write failing int tests** with a locked model and a steward + a model admin (separate entity on `direct`, one on `approval`): steward refused with code `locked` for `createMember`, `updateMember`, `updateMembers` (every row refused), `setMemberStatus`, `importMembers`, `rollbackMember`, `submitChangeRequest`, `updateChangeRequest`, and an approver's `decideChangeRequest` (Review Focus 2: request still open, approved fine after unlock); model admin succeeds on create/update/import/approve; reads still work; Review Focus 1: open a transaction on connection A that calls `assertOpen` and writes, while connection B calls `lockModel` → B waits; after A commits, the row exists and the lock is set; then a fresh steward write is refused (no write after the lock); `withdrawChangeRequest` and comments still allowed (not member writes).
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project int -r packages/tests src/lock-guard.int.test.ts`
- [ ] **Step 3: Implement.** The `Open` parameter makes every `insertMember`/`writeUpdate` caller fail to compile until it calls `assertOpen` first.
- [ ] **Step 4: Run, expect PASS**; whole unit + int projects green; typecheck.
- [ ] **Step 5: Commit** `feat(lock): refuse member writes while a model is locked`

### Task 3: Commit, versions and retention

**Files:**
- Modify: `app/packages/functions/src/mdm/publication-functions.ts` and `hierarchy-functions.ts` (extract `publishEntityTx(tx, meta, by, note, modelVersion: number | null)` and `publishHierarchyTx(tx, …same…)`; the existing Functions call them), `lock-functions.ts` (`commitModel`, `listModelVersions`), `app/packages/functions/src/mdm/retention.ts` (skip versioned releases), `ReleaseDto`/`HierarchyReleaseDto` (`modelVersion: number | null`), both schema maps
- Create: `app/packages/functions/src/mdm/commit.ts` (pure: `commitErrors(input: CommitFacts): FieldError[]` from counts gathered by SQL)
- Modify: `docs/api.md`
- Test: `app/packages/tests/src/commit.test.ts` (unit), `app/packages/tests/src/commit.int.test.ts`

**Interfaces:**
- Consumes: lock state (Task 1), existing publish code, `mdm.Entity.rulesChangedAt/rulesValidatedAt`, `mdm.BusinessRule.enabled`.
- Produces: `commitModel({ modelCode, label? }) → Result<ModelVersionDto>`; `listModelVersions({ modelCode }) → ModelVersionDto[]` (any role that can see the model; newest first); `ModelVersionDto { number: number; label: string | null; committedBy: string; committedAt: string; releases: { kind: 'entity' | 'hierarchy'; code: string; releaseNumber: number }[] }`. `CommitFacts { locked: boolean; entities: { code; warnings; notValidated; hasRules; members; stale }[]; hierarchies: { code; sensitive: string | null; tableHeldBy: string | null }[]; entityTablesHeldBy: { code; heldBy: string | null }[] }`.

- [ ] **Step 1: Write failing tests.** Unit — `commitErrors`: unlocked → only the lock error; warnings in a rule-less entity → error; a ruled empty entity with `stale` → no error; `notValidated` and `stale` on a ruled entity with members → two errors; sensitive hierarchy and held table names → errors; all errors at once. Int — commit as model admin on a locked model with two entities and one hierarchy: version 1 with three releases each carrying `modelVersion 1`, `pub.ModelVersion` has three rows, model unlocked, `model.committed` plus three release events in the outbox, security log `commit`; second commit after relock → version 2; Review Focus 3: commit with warnings → refused, `listReleases` unchanged, model still locked, errors list every entity at once; Review Focus 4: pre-create a conflicting `pub` table for one entity → commit refused or rolled back with no release rows and no version; steward → Forbidden; `listModelVersions` returns both versions newest first; Review Focus 5: with a `releases` retention policy keeping 1, run retention → versioned releases kept, an older unversioned one pruned.
- [ ] **Step 2: Run, expect FAIL** (`commit.test.ts` unit; `commit.int.test.ts` int).
- [ ] **Step 3: Implement.** Gather `CommitFacts` with set-based queries inside the transaction after taking the model row lock; return `fail(commitErrors(...))` before any write.
- [ ] **Step 4: Run, expect PASS**; whole unit + int projects green (existing publication and retention tests unchanged); typecheck.
- [ ] **Step 5: Commit** `feat(lock): commit a model as one version`

### Task 4: Frontend and docs

**Files:**
- Create: `app/packages/frontend/src/mdm/ModelLock.tsx` (lock/unlock/commit controls, commit dialog, versions list) + spec
- Modify: `CatalogDesigner.tsx` (mount `ModelLock` on the model page), `AppShell.tsx` (banner "Locked by {by} since {at}" + note on every page of a locked model), `MemberList.tsx`, `MemberDetail.tsx`, the import wizard, the change-request views (disable save/edit/import/submit/approve for non-model-admins with the banner's reason), `docs/operations.md` (period-end procedure: lock, validate all, fix, commit), `CHANGELOG.md` (2.0.0 unreleased: E12 entry)
- Test: `ModelLock.spec.tsx`, specs of the modified components

**Interfaces:**
- Consumes: `ModelDto.lock`, `ModelDto.canAdmin`, `lockModel`, `unlockModel`, `commitModel`, `listModelVersions` (Tasks 1–3).

- [ ] **Step 1: Write failing specs:** ModelLock — admin sees Lock (with optional note) on an open model, Unlock and Commit on a locked one; Commit dialog sends `{ modelCode, label }`, shows every returned field error as a list, closes and refreshes on success; versions list shows number, label, who, when; non-admin sees no buttons. Banner shown on a locked model with by/at/note. MemberList/MemberDetail/import/change-request approve controls disabled for a non-admin on a locked model and enabled for a model admin. vitest-axe passes on ModelLock.
- [ ] **Step 2: Run, expect FAIL:** `npm test`
- [ ] **Step 3: Implement** with the existing UI kit and `DESIGN.md` (repo root); no new dependencies.
- [ ] **Step 4: Run, expect PASS**, plus `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(ui): lock, unlock and commit a model`
