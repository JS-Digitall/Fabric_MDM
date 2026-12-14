# E5 Outbox and Job Runner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every member, change request and publish change leaves an outbox event in its own transaction, and one `runJobs` Function dispatches events and applies retention (including release pruning) on a schedule.

**Architecture:** A `mdm.Outbox` table is written by a small `outbox.ts` helper from the three places that already write inside a transaction (`writeHistory`, the change request helpers, the release insert). A `jobs.ts` module holds the outbox dispatcher and the job runner (lease, due time, time budget); `jobs-functions.ts` exposes it as Functions; retention's body moves to `retention.ts` so the retention job and `applyRetention` share it. The ops CLI gets `jobs` and `outbox` commands. What starts `runJobs` on Fabric is decided by spike S1.

**Tech Stack:** TypeScript, `mssql` 12, Rayfin user data functions (`@microsoft/fabric-user-data-functions`), vitest (unit, int on rayfin-local + local SQL Server, fabric), SQL Server / Fabric SQL database.

**Spec:** [docs/superpowers/specs/2026-12-14-e5-outbox-job-runner-design.md](../specs/2026-12-14-e5-outbox-job-runner-design.md)

All paths below are relative to `app/packages/` unless they start with `docs/`.

## Global Constraints

- 240 s per Function invocation; `runJobs` stops starting work at 200 s (`BUDGET_MS = 200_000`, as retention today).
- Outbox payloads carry keys only, never attribute values.
- An event is written in the same transaction as its change; a rolled-back change leaves no event.
- Event kinds, exactly: `member.changed`, `request.submitted`, `request.updated`, `request.withdrawn`, `request.decided`, `request.commented`, `release.published`.
- Jobs, exactly: `outbox` (everyMinutes 0), `retention` (everyMinutes 1440). Order per run: outbox, then retention.
- Lease: 5 minutes. Backoff after a handler failure: 1, 5, 15, 60 min, then hourly; `dead` after 10 attempts.
- Retention categories become `history`, `changeRequests`, `securityLog`, `releases`, `outbox`. Only `outbox` has a default policy: 30 days. Each entity's latest release is never pruned. `dead` events are never deleted by retention.
- `runJobs` is allowed for global administrators, and (Task 7) for the scheduler identity; nothing else changes in authorization.
- Migration v10 is new; migrations 1 to 9 are never edited.
- Every step's tests run with `npm run test:int` (from `app/`, needs rayfin-local serving and local SQL Server, see docs/dev-setup.md) or `npx vitest run --project unit <file>` in `tests/`. `npm run typecheck` and `npm run lint` stay green.

Deviation from the spec, decided here: the outbox has `actorEmail` but no `actorUserId` column (`writeHistory` only has the email), and `invocationId` is written as NULL until S1 shows Function code can read it (Task 0 records whether; threading it through is a follow-up, marked with a `shortcut:` comment in `outbox.ts`).

## Review Focus

1. A transaction that rolls back after `emit` ran, and a refused change (stale version), must leave no outbox row. Pinned in Task 2.
2. Two `runJobs` at once (the schedule and a manual `ops jobs run`) must not both run a job; the second reports `skipped`. Pinned in Task 5.
3. An entity whose only release is older than the cutoff keeps that release. Pinned in Task 4.
4. A release whose `pub` table was dropped by hand must not fail retention; its `mdm.Release` row is still removed. Pinned in Task 4.
5. A dead event retried with `ops outbox retry` goes only to the handler that failed, not again to the one that delivered. Pinned in Task 3.

---

### Task 0: Spike S1, who can start `runJobs` on Fabric (throwaway, half a day)

**Files:**
- Modify: `docs/superpowers/specs/2026-12-14-e5-outbox-job-runner-design.md` (§8 Spike findings)
- Throwaway, not committed: a `ping` Function returning `ctx.getClaims()` keys (`email`, `sub`, `oid`, `appid`, `idtyp`) and whatever invocation id `ctx` exposes.

- [ ] **Step 1:** Add `ping` locally, `rayfin deploy` to a non-prod environment (docs/deploy.md).
- [ ] **Step 2:** Try the Fabric user data function scheduler on the app's functions (is the app listed as a user data functions item; can a schedule target `ping`?).
- [ ] **Step 3:** Try a pipeline with a Functions activity, type Fabric user data functions, targeting `ping`.
- [ ] **Step 4:** Try `npm run ops` style invocation of `ping` from a Windows scheduled task as a service account with a cached Rayfin CLI sign-in.
- [ ] **Step 5:** Write §8: per trigger, works or not; the claims that arrive (is there `email`; which claim is a stable id); how a failure surfaces (does a thrown error fail the run and send the failure email); the shortest schedule interval; whether an invocation id is readable from `ctx`. State the pick: scheduler path (Task 7) if a trigger works and gives a stable id without email; plain admin call if it arrives with an administrator's email (Task 7 skipped); fallback 1 (ops CLI scheduled task, Task 7 skipped) otherwise.
- [ ] **Step 6:** Remove `ping`, redeploy, commit the spec.

```bash
git add -- docs/superpowers/specs/2026-12-14-e5-outbox-job-runner-design.md
git commit -m "docs(e5): spike S1 findings" -- docs/superpowers/specs/2026-12-14-e5-outbox-job-runner-design.md
```

### Task 1: Migration v10 and shared types

**Files:**
- Modify: `functions/src/migrations/index.ts` (append version 10)
- Modify: `shared/src/mdm.ts` (types and Function contract)
- Test: `tests/src/migrate.int.test.ts`

**Interfaces:**
- Produces (SQL): `mdm.Outbox (id bigint IDENTITY PK, at datetime2(3) DEFAULT SYSUTCDATETIME(), kind nvarchar(30) CHECK (kind IN (<the 7 kinds>)), modelCode nvarchar(64) NOT NULL, entityCode nvarchar(64) NOT NULL, memberCode nvarchar(100) NULL, changeRequestId uniqueidentifier NULL, version int NULL, actorEmail nvarchar(254) NULL, channel nvarchar(10) NULL, invocationId nvarchar(64) NULL, state nvarchar(10) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','dead')))`, index `IX_Outbox_state (state, id)`.
- `mdm.OutboxDelivery (eventId bigint NOT NULL REFERENCES mdm.Outbox(id) ON DELETE CASCADE, handler nvarchar(50) NOT NULL, state nvarchar(10) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','dead')), attempts int NOT NULL DEFAULT 0, nextAttemptAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(), lastError nvarchar(1000) NULL, deliveredAt datetime2(3) NULL, PRIMARY KEY (eventId, handler))`.
- `mdm.Job (name nvarchar(30) PK, everyMinutes int NOT NULL, enabled bit NOT NULL DEFAULT 1, leaseUntil datetime2(3) NULL, lastStartedAt datetime2(3) NULL, lastFinishedAt datetime2(3) NULL, lastOutcome nvarchar(10) NULL CHECK (lastOutcome IN ('ok','partial','failed')), lastResult nvarchar(max) NULL, lastRunBy nvarchar(254) NULL)`, seeded `('outbox', 0)`, `('retention', 1440)`.
- RetentionPolicy category CHECK replaced (inline constraint: look its name up as v8 does for SecurityLog) to allow `'releases','outbox'`; seed `('outbox', 30, 'system')`.
- SecurityLog action CHECK `CK_SecurityLog_action` dropped and re-added with `'jobs'` added.
- `CREATE INDEX IX_Release_publishedAt ON mdm.Release (publishedAt)`.
- Produces (TS, `shared/src/mdm.ts`):

```ts
export type RetentionCategory = 'history' | 'changeRequests' | 'securityLog' | 'releases' | 'outbox';
export type OutboxKind = 'member.changed' | 'request.submitted' | 'request.updated' | 'request.withdrawn'
  | 'request.decided' | 'request.commented' | 'release.published';
export type JobName = 'outbox' | 'retention';
export type JobOutcomeKind = 'ok' | 'partial' | 'failed';
export interface JobStatus {
  name: JobName; everyMinutes: number; enabled: boolean; running: boolean; dueAt: string;
  lastStartedAt: string | null; lastFinishedAt: string | null; lastOutcome: JobOutcomeKind | null; lastResult: unknown; lastRunBy: string | null;
}
export interface JobOutcome { name: JobName; outcome: JobOutcomeKind | 'skipped'; result: unknown }
export interface OutboxCounts { pending: number; done: number; dead: number }
// in MdmFunctionsSchema:
runJobs: { input: { input: { jobs?: JobName[]; force?: boolean } }; output: JobOutcome[] };
listJobs: { input: { input: Record<string, never> }; output: { jobs: JobStatus[]; outbox: OutboxCounts } };
setJobEnabled: { input: { input: { name: JobName; enabled: boolean } }; output: Result<JobStatus> };
retryOutbox: { input: { input: { id?: number; dead?: boolean } }; output: Result<{ retried: number }> };
```

- [ ] **Step 1: Failing test** in `migrate.int.test.ts`: `test('v10 creates outbox, jobs and new retention categories')` asserts after migrating: `OBJECT_ID('mdm.Outbox')`, `mdm.OutboxDelivery`, `mdm.Job` not null; `SELECT name, everyMinutes FROM mdm.Job ORDER BY name` equals `[{name:'outbox',everyMinutes:0},{name:'retention',everyMinutes:1440}]`; `SELECT keepDays FROM mdm.RetentionPolicy WHERE category='outbox'` is `30`; inserting a policy `('releases', 90, 'x')` succeeds; inserting an Outbox row with kind `'nope'` throws.
- [ ] **Step 2:** Run `npm run test:int -- migrate` → FAIL (no v10).
- [ ] **Step 3:** Add version 10 and the shared types. The four Functions enter `MdmFunctionsSchema` now, so `tests/src/contract.test.ts` fails until Task 5 registers them and adds their names to `MDM_FUNCTION_NAMES`; that is expected between Tasks 1 and 5.
- [ ] **Step 4:** Run `npm run test:int -- migrate` → PASS; `npm run typecheck` → PASS (fix any exhaustive `RetentionCategory` switches, e.g. `CATEGORIES` in `retention-functions.ts` and `ops/src/cli.ts`, by adding the two categories).
- [ ] **Step 5: Commit** `feat(db): v10 outbox, job and retention categories`.

### Task 2: Emit outbox events from every write

**Files:**
- Create: `functions/src/mdm/outbox.ts`
- Modify: `functions/src/mdm/member-core.ts` (`writeHistory`), `functions/src/mdm/change-requests.ts` (`insertRequest`, `updateRequestRow`, `addComment`), `functions/src/mdm/publication-functions.ts` (release insert)
- Test: `tests/src/outbox.int.test.ts`

**Interfaces:**
- Consumes: v10 tables, `OutboxKind` (Task 1).
- Produces:

```ts
export interface OutboxEvent {
  kind: OutboxKind; modelCode: string; entityCode: string; memberCode?: string | null;
  changeRequestId?: string | null; version?: number | null; actorEmail: string | null; channel?: Channel | null;
}
export async function emit(tx: sql.Transaction, e: OutboxEvent): Promise<void>;
/** Inserts one event for an existing change request, copying model, entity and member from mdm.ChangeRequest. */
export async function emitForRequest(tx: sql.Transaction, kind: OutboxKind, changeRequestId: string, actorEmail: string): Promise<void>;
```

Mapping: `writeHistory` → `member.changed` (version = row.version, channel, changeRequestId, actor = `by`). `insertRequest` → `request.submitted`. `updateRequestRow` with `proposal` → `request.updated`; with state `withdrawn` → `request.withdrawn`; `approved`/`rejected` → `request.decided` (actor = `decidedBy`; `updateRequestRow` needs the editor's email for `request.updated`: add a trailing `by: string` parameter and pass it from the callers in `change-request-functions.ts`). `addComment` → `request.commented` (actor = author). Release insert → `release.published` with `version` = release number.

- [ ] **Step 1: Failing tests** in `outbox.int.test.ts` (own model per file via `uniqueCode`; read rows with `sqlAdmin()` filtered by `modelCode`):
  - `creating and editing a member writes member.changed with its version` → kinds `['member.changed','member.changed']`, versions `[1,2]`, `actorEmail` the steward's.
  - `submit, edit, comment, approve a request writes four request events` → kinds in id order `['request.submitted','request.updated','request.commented','request.decided']` and one `member.changed` with that `changeRequestId`.
  - `withdraw writes request.withdrawn`.
  - `publish writes release.published with the release number` → `version` = 1.
  - `import of 3 rows writes 3 member.changed`.
  - `no event when the transaction rolls back` (Review Focus 1): `const tx = new sql.Transaction(await sqlApp()); await tx.begin(); await emit(tx, { kind: 'member.changed', modelCode: m, entityCode: 'E', actorEmail: null }); await tx.rollback();` → outbox count for `m` unchanged.
  - `no event when an update is refused`: `updateMember` with a stale `expectedVersion` → `ok: false` and outbox count for the model unchanged.
  - `events carry no attribute values`: `SELECT COL_LENGTH('mdm.Outbox','values')` is null (structural guard) and the member event row has only key columns set.
- [ ] **Step 2:** Run `npm run test:int -- outbox` → FAIL.
- [ ] **Step 3:** Implement `emit` and `emitForRequest` (`INSERT INTO mdm.Outbox (...) SELECT ... FROM mdm.ChangeRequest WHERE id = @id`) and call them at the five places. `invocationId` stays NULL with `// shortcut: invocationId not threaded to emit; fill it once S1 shows ctx exposes it`.
- [ ] **Step 4:** Run `npm run test:int` (whole suite: every write path now emits) → PASS.
- [ ] **Step 5: Commit** `feat(outbox): emit an event with every member, request and release change`.

### Task 3: Outbox dispatcher

**Files:**
- Create: `functions/src/mdm/jobs.ts` (dispatcher now, runner in Task 5)
- Test: `tests/src/jobs.test.ts` (unit), `tests/src/jobs.int.test.ts` (int; this file also holds Task 5's tests so outbox processing in tests never runs in parallel)

**Interfaces:**
- Produces:

```ts
export interface OutboxHandler { name: string; handle(event: OutboxRow): Promise<void> }
export interface OutboxRow extends OutboxEvent { id: number; at: Date }
/** Registered handlers; E5 ships none. E7/E4b push theirs here at module load. */
export const handlers: OutboxHandler[];
/** Minutes to wait after the n-th failed attempt (n >= 1): 1, 5, 15, 60, then 60. */
export function backoffMinutes(attempts: number): number;
export const MAX_ATTEMPTS = 10;
/** Processes pending events in id order, batches of 500, until done or `deadline` (epoch ms). */
export async function dispatchOutbox(db: sql.ConnectionPool, hs: OutboxHandler[], deadline: number): Promise<{ done: number; failed: number; dead: number; complete: boolean }>;
/** Moves dead deliveries (one event, or all) back to pending with attempts 0; their events back to pending. */
export async function retryDead(db: sql.ConnectionPool, target: { id: number } | { all: true }): Promise<number>;
```

Per event: for each handler with no `done` delivery row, if its row is `pending` and `nextAttemptAt <= now` (or absent), call `handle`; success → upsert delivery `done`, `deliveredAt`; throw → `attempts + 1`, `lastError` (first 1000 chars), `nextAttemptAt = now + backoffMinutes(attempts)`, `dead` when `attempts >= MAX_ATTEMPTS`. Event → `done` when every current handler is `done` (with no handlers: `done` at once); `dead` when any delivery is `dead`. Events waiting on a backoff are skipped, not blocking later ids.

- [ ] **Step 1: Failing unit test** `backoffMinutes` → `[1,2,3,4,5,10].map(backoffMinutes)` equals `[1,5,15,60,60,60]`.
- [ ] **Step 2: Failing int tests** (call `dispatchOutbox(await sqlApp(), [...fakes], Date.now() + 60_000)` directly; create events by editing members of this file's own model, assert on those ids only):
  - `with no handlers events become done`.
  - `a failing handler backs off and does not block the other` → handler A ok, B throws: delivery A `done`, B `pending` with attempts 1 and `nextAttemptAt` ≈ now + 1 min; event `pending`; second immediate dispatch does not call B again and does not call A again.
  - `ten failures make the delivery and event dead` (set `attempts = 9, nextAttemptAt = past` via `sqlAdmin`, dispatch once).
  - `retryDead sends only to the failed handler` (Review Focus 5) → after `retryDead({ id })` and a dispatch with A and B both ok, A was called 0 times, B once; event `done`.
  - `deadline in the past returns complete false and processes nothing`.
- [ ] **Step 3:** Run → FAIL. **Step 4:** Implement. **Step 5:** Run `npx vitest run --project unit src/jobs.test.ts` and `npm run test:int -- jobs` → PASS.
- [ ] **Step 6: Commit** `feat(outbox): dispatcher with per-handler delivery, backoff and dead letters`.

### Task 4: Retention module, release pruning and outbox cleanup

**Files:**
- Create: `functions/src/mdm/retention.ts`
- Modify: `functions/src/mdm/retention-functions.ts` (keep `getRetention`, `setRetention`, `applyRetention`; move the policy/count/delete code out)
- Test: `tests/src/retention.int.test.ts`

**Interfaces:**
- Produces:

```ts
export const CATEGORIES: RetentionCategory[]; // history, changeRequests, securityLog, releases, outbox
/** Runs every category with a policy until `deadline` (epoch ms); the body of today's applyRetention. */
export async function runRetention(db: sql.ConnectionPool, dryRun: boolean, deadline: number): Promise<RetentionRun>;
```

`releases`: candidates are `mdm.Release` rows with `publishedAt < cutoff` and `number < MAX(number)` of their entity. Per release: `DELETE TOP (5000) FROM <publicationTableName(model, entity)> WHERE releaseNumber = @n` until fewer than 5000, then delete the `mdm.Release` row; if `OBJECT_ID` of the table is null, delete only the `mdm.Release` row. Count = releases. Dry run counts releases. `outbox`: `DELETE TOP (5000) FROM mdm.Outbox WHERE state = 'done' AND at < @cut` (deliveries cascade). `setRetention` accepts the two new categories with the existing 30..36500 rule.

- [ ] **Step 1: Failing tests** (extend `ALL` with the new categories; seed releases by publishing via the API, then age them with `sqlAdmin` `UPDATE mdm.Release SET publishedAt = DATEADD(day,-100,...)`):
  - `releases older than the cutoff are pruned, the latest kept` → 3 releases aged 100 days, policy `releases` 30 → after apply, `listReleases` returns only number 3 and `pub` table has rows only for releaseNumber 3.
  - `an entity's only release is kept even when old` (Review Focus 3).
  - `a release whose pub table is gone is still removed` (Review Focus 4): drop the pub table with `sqlAdmin`, apply → `mdm.Release` rows for it gone except the latest, no error.
  - `outbox keeps pending and dead events` → done event aged 100 days deleted with policy 30; pending and dead events of the same age kept.
  - `dry run counts releases without deleting`.
  - existing retention tests still pass.
- [ ] **Step 2:** Run `npm run test:int -- retention` → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(retention): release pruning and outbox cleanup categories`.

### Task 5: Job runner and job Functions

**Files:**
- Modify: `functions/src/mdm/jobs.ts` (runner)
- Create: `functions/src/mdm/jobs-functions.ts`
- Modify: `functions/src/function_app.ts` (import it), `tests/src/contract.test.ts` (add the four names to `MDM_FUNCTION_NAMES`)
- Test: `tests/src/jobs.test.ts`, `tests/src/jobs.int.test.ts`

**Interfaces:**
- Consumes: `dispatchOutbox`, `handlers`, `retryDead` (Task 3), `runRetention` (Task 4), shared types (Task 1).
- Produces:

```ts
/** Due when never started or lastStartedAt + everyMinutes <= now. */
export function isDue(job: { everyMinutes: number; lastStartedAt: Date | null }, now: Date): boolean;
/** Runs the named (or all enabled, due) jobs in order outbox, retention; never throws for a job failure. */
export async function runJobs(db: sql.ConnectionPool, opts: { jobs?: JobName[]; force?: boolean; by: string; started: number }): Promise<JobOutcome[]>;
```

Runner per job: lease with `UPDATE mdm.Job SET leaseUntil = DATEADD(minute, 5, SYSUTCDATETIME()), lastStartedAt = SYSUTCDATETIME(), lastRunBy = @by WHERE name = @n AND (leaseUntil IS NULL OR leaseUntil < SYSUTCDATETIME())`; 0 rows → `skipped`. Outbox gets `deadline = min(started + 100_000, started + BUDGET_MS)`; retention gets `started + BUDGET_MS`. Outcome `ok` / `partial` (`complete === false`) / `failed` (caught error, message in `lastResult.error`); write `lastFinishedAt`, `lastOutcome`, `lastResult` (JSON of the job's return), `leaseUntil = NULL`. One console line per job: `[mdm] job <name> <outcome> <json>`. Disabled jobs are skipped unless named in `jobs`. `force` ignores due time.

Functions (all: `callerIdentity` → `loadCaller` → `canCreateModels`, else `refuse('Forbidden: only a global administrator can run jobs')`):
- `runJobs`: validate `jobs` ⊂ `['outbox','retention']` (else refuse); call runner with `by` = caller email; if any outcome is `failed`, `throw new Error('Jobs failed: <names>')` after the runner recorded them, so a scheduler or pipeline marks the run failed; else return outcomes.
- `listJobs`: `JobStatus[]` (`running` = `leaseUntil > now`, `dueAt` = `lastStartedAt + everyMinutes` or now) and `OutboxCounts`.
- `setJobEnabled`: update; `writeLog` action `'jobs'`, before/after `{ name, enabled }`.
- `retryOutbox`: exactly one of `id` or `dead: true` (else field error); calls `retryDead`; `writeLog` action `'jobs'`.

- [ ] **Step 1: Failing unit test** `isDue`: never started → true; retention started 1439 min ago → false; 1440 → true; outbox (0) started just now → true.
- [ ] **Step 2: Failing int tests** in `jobs.int.test.ts`:
  - `a steward cannot run jobs` → `runJobs` refused with `Forbidden`.
  - `runJobs dispatches pending events and records the outcome` → a member edit's event is `done`; `listJobs` shows outbox `lastOutcome 'ok'`, `lastRunBy` the admin email.
  - `retention runs only when due` → after one `runJobs`, a second immediate `runJobs` returns outcomes for `outbox` only (a job that is not due is left out, not `skipped`); with `force: true` both.
  - `a leased job is skipped` (Review Focus 2): set `leaseUntil` to now + 5 min on `retention` via `sqlAdmin`; `runJobs({ jobs: ['retention'], force: true })` → outcome `skipped`; reset lease after.
  - `a failing job is recorded and fails the call`: make retention fail (temporarily `DENY EXECUTE ON mdm.PurgeSecurityLog` to the app user with a `securityLog` policy set, restore in `finally`) → invoke rejects with `Jobs failed: retention`; `listJobs` shows `lastOutcome 'failed'` with the error text, and outbox still ran (`ok`).
  - `disabled jobs do not run` → `setJobEnabled({ name: 'outbox', enabled: false })`, `runJobs` → no outbox outcome; security log has a `jobs` entry; re-enable.
  - `retryOutbox needs an id or dead` → field error when both or neither.
- [ ] **Step 3:** Run → FAIL. **Step 4:** Implement; also make `applyRetention` call `runRetention(db, dryRun, started + BUDGET_MS)`.
- [ ] **Step 5:** Run `npm run test:int` and `npx vitest run --project unit` → PASS; `npm run typecheck && npm run lint` → PASS.
- [ ] **Step 6: Commit** `feat(jobs): runJobs with lease, due times and time budget`.

### Task 6: Ops CLI

**Files:**
- Modify: `ops/src/cli.ts` (USAGE, `CATEGORIES`, commands)
- Test: none beyond typecheck; the commands are thin calls (exercised in Task 8 on Fabric)

Commands: `jobs show` (one line per job: name, enabled, due at, last outcome and finish time, last run by; then `outbox: <pending> pending, <done> done, <dead> dead`); `jobs run [--job <name>] [--force]` (prints each outcome; exit 1 when the call rejects); `jobs enable|disable <name>`; `outbox retry <id>` / `outbox retry --dead`. `retention set` accepts `releases` and `outbox`. Add `job: { type: 'string' }` and `dead: { type: 'boolean' }` to `parseArgs`.

- [ ] **Step 1:** Implement. **Step 2:** `npm run typecheck && npm run lint` → PASS; `npm run ops -- --help` lists the new commands.
- [ ] **Step 3:** Against rayfin-local (`MDM_FABRIC_API_URL`/`MDM_FABRIC_PUBLISHABLE_KEY` pointing at it, signed in as the bootstrap admin per docs/dev-setup.md): `npm run ops -- jobs run --force` prints `outbox ok` and `retention ok`; `npm run ops -- jobs show` prints both jobs.
- [ ] **Step 4: Commit** `feat(ops): jobs and outbox commands`.

### Task 7: Scheduler identity (only if S1 picked the scheduler path)

Skip this task, and say so in the spec's §8, if S1 found a trigger that arrives with an administrator's email, or picked fallback 1.

**Files:**
- Modify: `functions/src/mdm/authz.ts`, `functions/src/mdm/jobs-functions.ts`
- Test: `tests/src/authz.test.ts`

**Interfaces:**
- Produces:

```ts
/** True when the host-verified claim S1 named (e.g. `oid` or `sub`) equals the MDM_SCHEDULER_ID setting. Never true when the setting is unset or blank. */
export function isScheduler(claims: Record<string, unknown>, schedulerId: string | undefined): boolean;
```

`runJobs` checks `isScheduler(ctx.getClaims(), setting(ctx, 'MDM_SCHEDULER_ID'))` before `callerIdentity`; a scheduler run uses `by = 'scheduler'` and writes one `writeLog` entry (action `'jobs'`, `byEmail 'scheduler'`, after = outcomes). Every other Function is unchanged: without an email claim `callerIdentity` already refuses it.

- [ ] **Step 1: Failing unit tests**: matching id → true; other id → false; setting undefined or `'  '` → false; claim missing → false; claim not a string → false.
- [ ] **Step 2:** Run `npx vitest run --project unit src/authz.test.ts` → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(jobs): scheduler identity may run jobs and nothing else`.

### Task 8: Docs, Fabric check and changelog

**Files:**
- Modify: `docs/operations.md` (replace the retention "Scheduling" paragraph with a "Jobs" section: what runs, how often, `ops jobs` and `ops outbox` commands, the trigger S1 picked and how to set it up, `MDM_SCHEDULER_ID` if Task 7 ran, what a failed run looks like and how to find it with the 1.1 error query), `docs/deploy.md` (the trigger setup step), `docs/api.md` (the four new Functions), `CHANGELOG.md` (`## 1.2.0 (unreleased)` with E5), `tests/src/fabric/mdm.fabric.test.ts`
- Modify: spec §8 if anything changed while building.

- [ ] **Step 1:** Add to the Fabric suite: `runJobs({ force: true })` as the deploying administrator returns outcomes for `outbox` and `retention` with no `failed`.
- [ ] **Step 2:** Deploy to the non-prod environment; `npm run test:fabric` → PASS.
- [ ] **Step 3:** Set up the picked trigger on the non-prod environment at a 5-minute interval (or the shortest S1 found); after two intervals `npm run ops -- jobs show` shows `lastRunBy` as the trigger's identity (`scheduler` or the service account) and `lastOutcome ok`. This is the spec's exit check.
- [ ] **Step 4:** Write the docs.
- [ ] **Step 5: Commit** `docs(e5): jobs, scheduling and changelog`.
