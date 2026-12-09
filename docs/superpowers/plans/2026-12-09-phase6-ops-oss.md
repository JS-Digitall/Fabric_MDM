# Phase 6: Operations and OSS readiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Caller errors that stay readable on Fabric, a retention policy with a dry run, configuration promotion between environments, ops docs, a sample model and an OSS-ready repo.

**Architecture:**
- Caller errors become `UserThrownError`.
- Retention: migration 8 plus three Functions in `retention-functions.ts`.
- A new `packages/ops` workspace holds a pure config planner, a runner that calls the existing Functions, and a CLI (`npm run ops`). The CLI signs in to a deployed app through the Entra exchange that moves out of the Fabric test client.

**Tech Stack:** TypeScript, `@microsoft/fabric-user-data-functions` 2.1, mssql 12, Rayfin client 2.1, vitest 4.

**Spec:** `docs/superpowers/specs/2026-12-09-phase6-ops-oss-design.md`

## Global Constraints
- Never edit migrations 1–7; add version 8.
- Every new Function is in `MdmFunctionsSchema` and `docs/api.md` (contract test).
- Retention categories: `history`, `changeRequests`, `securityLog`. `keepDays` 30..36500, and `null` means keep forever. Batches of 5,000, with a time budget of 200 s.
- Promotion never retypes attributes, never deletes, and never touches grants or owners.
- Package `format: "fabric-mdm-config"`, `version: 1`.
- Root licence: MIT, "Copyright (c) 2026 JS-Digitall" (provisional).
- Do not touch the model-creation UI.
- Commits carry `Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>`.

## Review Focus
- **Retention on a member with a single version.** The version must survive any cutoff. Covered by a test in Task 2.
- **Approved change request still referenced by a kept history version.** It must survive. Covered by a test in Task 2.
- **Import run twice.** The second plan must be empty, with no duplicate rules or attributes. Covered by a test in Task 4.
- **Reference attribute pointing at an entity defined later in the package or in another model.** Entities are created before any attribute. Covered by a test in Task 3.
- **Non-admin calls to retention.** They must reject with a `Forbidden` message, not an internal error. Covered by a test in Task 2.

---

### Task 1: Caller errors keep their message

**Files:**
- Create: `app/packages/functions/src/mdm/refuse.ts`
- Modify: `authz.ts`, `member-core.ts`, `catalog-functions.ts`, `security-functions.ts`, `change-request-functions.ts`, `publication.ts` (all in `mdm/`), and `query.ts`, at the caller-error throws listed in the spec.
- Modify: `app/packages/frontend/src/lib/mdm.ts` (+ spec), `app/packages/tests/src/fabric/mdm.fabric.test.ts`
- Test: `app/packages/tests/src/api.int.test.ts`, `app/packages/frontend/src/lib/mdm.spec.ts`

**Interfaces:**
- Produces:
  - `refuse(message: string): UserThrownError` (`mdm/refuse.ts`).
  - `functionErrorMessage(e: unknown): string` (frontend `lib/mdm.ts`).

- [ ] **Write failing tests.**
  - int: a readonly user calling `createModel` rejects, and the error is a `UserThrown` error: the message matches `/Forbidden: only a global administrator/` and does not contain `internal execution error`.
  - frontend:
    - `functionErrorMessage(new Error('Function invocation failed: {"errorCode":"UserThrown","message":"Forbidden: write on M.E"}'))` returns `"You don't have permission: write on M.E"`.
    - A plain `Error('boom')` returns `'boom'`.
- [ ] Run them and see them fail.
- [ ] Implement `refuse` and replace the caller-error throws. Internal ones keep `new Error`: query.ts unknown attribute type, SQL error rethrow, `db.ts`, `bootstrap.ts`.
- [ ] In `mdm()`, catch and rethrow `new Error(functionErrorMessage(e))`.
- [ ] Fabric suite: the self-approval check asserts `rejects.toThrow(/forbidden/i)`.
- [ ] Run `npm run typecheck`, `npm test`, `npm run test:int`; all green.
- [ ] Commit `feat(6a): caller errors keep their message on Fabric`.

### Task 2: Retention (B-18)

**Files:**
- Modify: `migrations/index.ts` (version 8), `app-grants.ts` (`EXECUTE` on `mdm.PurgeSecurityLog`; SecurityLog stays `SELECT, INSERT`), `tests/src/db.ts` (reset drops procedures), `function_app.ts`, `shared/src/mdm.ts`, `frontend/src/mdm/security/ChangeLogTab.tsx` (label `retention: 'Retention'`), `docs/api.md`
- Create: `functions/src/mdm/retention-functions.ts`
- Test: `tests/src/retention.int.test.ts`

**Interfaces:**
- Produces:
  - `type RetentionCategory = 'history' | 'changeRequests' | 'securityLog'`
  - `interface RetentionPolicy { category: RetentionCategory; keepDays: number; updatedBy: string; updatedAt: string }`
  - `interface RetentionRun { dryRun: boolean; complete: boolean; categories: { category: RetentionCategory; keepDays: number; cutoff: string; count: number }[] }`
  - Functions:
    - `getRetention: { input: { input: Record<string, never> }; output: RetentionPolicy[] }`
    - `setRetention: { input: { input: { category: RetentionCategory; keepDays: number | null } }; output: Result<RetentionPolicy | null> }`
    - `applyRetention: { input: { input: { dryRun: boolean } }; output: Result<RetentionRun> }`
  - `SecurityLogEntry.action` gains `'retention'`.

- [ ] **Write failing int tests** (backdate rows with `sqlAdmin` UPDATEs):
  - A steward calling `getRetention` rejects `/Forbidden/`.
  - `setRetention` with `keepDays: 10` is `invalid` on `keepDays`.
  - `setRetention` of `history` to 30 lists it and writes a `retention` security-log entry.
  - Dry run counts and deletes nothing: member A has versions 1–3 backdated 400 days, so the count is 2.
  - The real run deletes versions 1–2 and keeps 3. Member B has a single version backdated 400 days, and it is kept.
  - With `changeRequests` at 30: a withdrawn request backdated 400 days is deleted with its comment. An approved request referenced by a kept history version survives. A pending request backdated 400 days survives.
  - With `securityLog` at 30: an entry backdated 400 days is deleted. The run's own `retention` entry exists afterwards.
  - Without policies, `applyRetention` returns an empty `categories` with `complete: true`.
- [ ] Run them and see them fail.
- [ ] Implement migration 8 as in the spec (with the CHECK lookup and replace on `SecurityLog.action`), the grants, and the three Functions. Caller check: `canCreateModels(caller)`, else `refuse`.
- [ ] Register the Functions in the schema and `function_app.ts`, update `docs/api.md` and the ChangeLog label.
- [ ] Run `npm run typecheck`, `npm test`, `npm run test:int`; all green.
- [ ] Commit `feat(6a): retention policy and run (B-18)`.

### Task 3: Config package and planner (pure)

**Files:**
- Create: `app/packages/ops/{package.json,tsconfig.json}`, `ops/src/config.ts`
- Modify: root `app/package.json` (script `ops`), `app/tsconfig.json` (reference), `tests/tsconfig.json` (include `../ops/src/**/*`)
- Test: `tests/src/config-plan.test.ts`

**Interfaces:**
- Produces (`ops/src/config.ts`):
  - `ConfigPackage`, `ConfigModel`, `ConfigEntity`, `ConfigAttribute`, `ConfigMember` (shape as in the spec).
  - `type Step = { fn: keyof MdmFunctionsSchema; input: unknown; why: string }`
  - `interface Plan { steps: Step[]; conflicts: string[]; notes: string[] }`
  - `interface TargetState { catalog: CatalogDto; rules: Record<string, FieldRule[]> }`, where `rules` is keyed by `model.entity`.
  - `planConfig(pkg: ConfigPackage, target: TargetState): Plan`. Reference data is not planned here.
  - `buildPackage(catalog: CatalogDto, rules: Record<string, FieldRule[]>, members?: Record<string, ConfigMember[]>, now?: Date): ConfigPackage`
  - `validatePackage(x: unknown): ConfigPackage`, which throws on a wrong format or version.

- [ ] **Write failing unit tests:**
  - Against an empty target: steps start with `createModel`, then every `createEntity` before any `addAttribute`. A reference to an entity in a second model is ordered after both `createEntity` steps.
  - A target equal to the package (built by `buildPackage` from it) gives an empty plan.
  - A different `length` gives a conflict naming `M.E.attr`, and no step.
  - A different display name gives an `updateAttribute` step.
  - A target rule not in the package gives `setFieldAccess` with `access: null`.
  - A same-named duplicate rule with different fields gives `saveDuplicateRule` with the target `id`. An extra target rule gives a note.
  - A different `editMode` gives `setEditMode`. Different `scopeAttrs` give `setScopeAttrs` after the `addAttribute` steps.
  - `validatePackage({format:'x'})` throws.
- [ ] Run them and see them fail.
- [ ] Implement.
- [ ] Run `npm run -w @rayfin-app/tests test -- --project unit` and `npm run typecheck`; all green.
- [ ] Commit `feat(6b): configuration package and planner (B-31)`.

### Task 4: Runner, CLI and sample

**Files:**
- Create:
  - `ops/src/runner.ts`
  - `ops/src/target.ts` (sign-in, moved from `tests/src/fabric/client.ts`, which re-exports it)
  - `ops/src/cli.ts`
  - `samples/customer-model.json` at the repo root
- Test: `tests/src/config.int.test.ts`

**Interfaces:**
- Consumes: Task 3 `planConfig`, `buildPackage`, `validatePackage`. Task 2 retention Functions.
- Produces:
  - `type Fns = MdmClient['functions']`, structurally `{ [K in keyof MdmFunctionsSchema]: { invoke(a: MdmFunctionsSchema[K]['input']): Promise<MdmFunctionsSchema[K]['output']> } }`
  - `exportConfig(fns, { withReferenceData }): Promise<ConfigPackage>`
  - `readTarget(fns): Promise<TargetState>`
  - `importConfig(fns, pkg, { apply, allowConflicts, withReferenceData, log }): Promise<{ plan: Plan; applied: number; referenceRows: number }>`
  - `signInDeployment(name?: string): Promise<FabricClient>`

- [ ] **Write failing int tests** (local admin client):
  - Import the sample, with a unique model code, with `apply: true`, `withReferenceData: true`. Export it again. The models' entities, attributes, field rules and members equal the sample.
  - A second import plans 0 steps and imports 0 changed reference rows (`unchanged`).
  - With `apply: false`, nothing is created.
  - A conflict without `allowConflicts` makes `importConfig` throw `/conflict/i`.
  - A non-global-admin export rejects `/Forbidden/`.
- [ ] Run them and see them fail.
- [ ] Implement the runner. Re-plan after each model? No: plan once and run the steps in order. A Function returning `ok:false` throws `Step N <fn> failed: <errors>`. Reference data: per entity, `previewImport` in chunks of 500; then `importMembers` for rows whose action is `create` or `update`, with `expectedVersion = baseVersion`.
- [ ] Implement the CLI with the commands in the spec, the sample JSON, and the npm script `ops` (build ops, then `node packages/ops/dist/cli.js`).
- [ ] Run `npm run typecheck`, `npm run test:int`, and `npm run ops -- config import --file ../samples/customer-model.json` against Fabric (dry run); all green, and the plan is printed.
- [ ] Commit `feat(6b): ops CLI, config import/export and sample model`.

### Task 5: Docs, licence, deploy and verify

**Files:**
- Create: `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/operations.md`, `docs/new-client.md`
- Modify: `README.md`, `PRODUCT.md`, `docs/deploy.md`, `docs/api.md`, `docs/dev-setup.md` (ops CLI), the overall design §6/§8, the phase 6 spec Findings

- [ ] Write the docs as the spec describes.
- [ ] Deploy:
  - `npx rayfin up --workspace-id ca0903ad-f7e3-4c44-8efa-634aab116e5d --item-name fabric-mdm --dry-run`, then without `--dry-run`.
  - `npm run test:fabric`: all green, including `/forbidden/i`.
- [ ] Add a Fabric suite test: retention `getRetention` and a dry run work. Promotion: export from the deployed app, then a dry-run import of that package has 0 steps.
- [ ] On Fabric: import the sample with `--apply` (adds model `CUST_SAMPLE`, non-destructive). Run the telemetry query in operations.md and record its output shape.
- [ ] Commit `docs(6c): ops, new-client guide, licence; phase 6 done`.
