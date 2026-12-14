# E5 Outbox and job runner (design)

Date: 2026-12-14. Release 1.2 "Never miss a change", first epic. Builds on the roadmap ([2026-12-14-roadmap-design.md](2026-12-14-roadmap-design.md)). Marked **(PO)**: decided by the product owner. Everything else is a builder call, open to correction.

## 1. Intent

Fabric MDM does nothing on its own today. Retention runs only when an administrator types `npm run ops -- retention run --apply` with a cached CLI sign-in ([operations.md](../../operations.md)), and nothing remembers that a change happened beyond the history row. 1.2 has to tell approvers about requests within minutes (E7) and tell operators about failures (E4b). Both need two things E5 provides:

1. **An outbox:** every change the app makes leaves an event row, written in the same transaction as the change, so no event is lost and none is sent for a change that rolled back.
2. **A job runner:** something that runs on a schedule, with no one at a keyboard, and does the due work: dispatches outbox events, applies retention, prunes old releases.

## 2. Goals, non-goals, anti-goals

**Goals**
- Every member change, change request event and publish writes exactly one outbox event in its own transaction.
- One function, `runJobs`, runs every due job within the 240 s Function limit and resumes unfinished work on the next run.
- On Fabric it runs on a schedule with no one signed in at a laptop, or, if the platform cannot start it, the fallback is written down and works.
- Retention and release pruning run on that schedule.

**Non-goals**
- Sending email or Teams messages (E7) and alert queries (E4b). E5 dispatches to handlers; it ships none that leave the app.
- A UI screen for jobs (E14). Administrators use the ops CLI.
- Service principal sign-in (E6).
- Events for metadata and security changes (designer, roles). The security log already records those; add them when a consumer needs them.

**Anti-goals** (from the master design): job logic outside the app that cannot be tested on rayfin-local; jobs that bypass the app's authorization or audit; an event sent for a change that did not commit; physical deletion of members.

## 3. Constraints

- Functions are Rayfin user data functions (`@microsoft/fabric-user-data-functions`, Node). Deployed, they reach the SQL database as the app identity (the app item owner); the caller is a person, known by `ctx.getClaims().email` and the Rayfin user id.
- 240 s per invocation. Retention already stops starting batches at 200 s (`BUDGET_MS`).
- Rayfin's docs say nothing about scheduling. Fabric can schedule a user data function item, and a pipeline's Functions activity can call one ([Learn: schedule a user data function](https://learn.microsoft.com/fabric/data-engineering/user-data-functions/schedule-functions), [Functions activity](https://learn.microsoft.com/fabric/data-factory/functions-activity)). Whether either reaches a Rayfin app's functions, and as whom, is unknown.
- Everything except the Fabric trigger must be testable on rayfin-local and local SQL Server.

## 4. Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (PO, picked)** | Jobs live in the app as one `runJobs` Function; something outside starts it: Fabric's scheduler or a pipeline if a spike shows they can, else the ops CLI on a scheduled task as a service administrator | Logic in TypeScript, tested locally, keeps authorization and audit. Runs as a named administrator account until E6 |
| B | A scheduled Fabric notebook runs the jobs against the database directly | Native scheduling, no Rayfin dependency; but logic duplicated in Python, not testable on rayfin-local, bypasses authorization and audit |
| C | Run due jobs piggy-backed on ordinary user calls | No platform dependency; nothing runs while nobody uses the app, so "notified within minutes" fails |

**(PO)** A, with the spike first.

## 5. Design

### 5.1 Spike S1: who can start `runJobs` on Fabric (first, half a day)

Deploy a throwaway `ping` Function that returns the caller's email claim and Rayfin user id. Try, in order:
1. The user data function scheduler on the app's functions (is the app visible as a user data functions item?).
2. A pipeline Functions activity, type Fabric user data functions.
3. The ops CLI (`npm run ops`) from a Windows scheduled task, as a service account with a cached sign-in.

Record for each: works or not, the identity the call arrives as, whether `email` is in the claims, and how a failure is reported. Also check whether Function code can read the Rayfin invocation id (the 1.1 support reference) from `ctx`. Write the findings into this spec (§8) and pick the first that works.

**If the call arrives without an MDM administrator's email (PO):** when the scheduler or pipeline call arrives as an identity with a stable id but no email (app owner, workspace identity, service principal), add a **narrow scheduler path**: a deployment setting `MDM_SCHEDULER_ID` names that id; a call from it may run `runJobs` and nothing else, every other Function refuses it, and its runs are recorded in the security log as `scheduler`. If the call has no stable id either, use **fallback 1**: the ops CLI on a scheduled task as a service administrator account. Either way the job logic in `runJobs` is unchanged.

### 5.2 Outbox

New table `mdm.Outbox` (migration v10):

| Column | Type | Notes |
|---|---|---|
| id | bigint identity PK | dispatch order |
| at | datetime2(3) | `SYSUTCDATETIME()` |
| kind | nvarchar(30) | see below, CHECK-constrained |
| modelCode, entityCode | nvarchar(64) | |
| memberCode | nvarchar(100) NULL | |
| changeRequestId | uniqueidentifier NULL | |
| version | int NULL | member version for member events |
| actorUserId, actorEmail | nvarchar NULL / nvarchar(254) | who did it |
| channel | nvarchar(10) NULL | as on history: ui, grid, import, api, rollback |
| invocationId | nvarchar(64) NULL | the Rayfin invocation id of the call that made the change, if S1 shows Function code can read it; else NULL *(builder call: no self-made id the error query could not link)* |
| state | nvarchar(10) | `pending` until every handler has delivered it, then `done`; `dead` if any delivery is dead; CHECK |

Index on `(state, id)`.

**Delivery per handler** *(builder call, after the review)*: table `mdm.OutboxDelivery (eventId, handler, attempts, nextAttemptAt, lastError, deliveredAt, state)` with PK `(eventId, handler)`. With two handlers (email and alerts), one failing must not resend the other's message on each retry. Handlers are still delivered at least once (a crash after sending but before recording repeats one send), so handlers must tolerate a repeat.

**Kinds:** `member.changed` (any member write that adds a history row, including create, status and rollback), `request.submitted`, `request.updated`, `request.withdrawn`, `request.decided`, `request.commented`, `release.published`.

**Payload: keys only, no attribute values.** Sensitive attributes and row scope must not leak through the outbox. A handler that needs values re-reads them through the normal access checks for its recipient. *(builder call)*

**Writing:** one helper `emit(tx, event)` in a new `outbox.ts`, called inside the existing transaction right where history, change request and release rows are inserted (`member-core.ts` history insert, `change-requests.ts` insert, update and comment, `publication-functions.ts` release insert). Bulk paths (grid Save all, import) emit one event per member row, set-based where the history insert is set-based. If an emit fails, the whole transaction rolls back.

### 5.3 Job runner

New table `mdm.Job` (migration v10), one row per job, seeded:

| Column | Notes |
|---|---|
| name PK | `outbox`, `retention` |
| everyMinutes | how often it is due: outbox 0 (every run), retention 1440 |
| enabled | bit, default 1 |
| leaseUntil | datetime2(3) NULL; a run holds the lease so two runs never overlap |
| lastStartedAt, lastFinishedAt | |
| lastOutcome | `ok`, `partial` (budget ran out, resumes next run), `failed` |
| lastResult | nvarchar(max) JSON summary (counts, error message) |
| lastRunBy | email of the caller, or `scheduler` |

**`runJobs` Function** (`jobs-functions.ts`):
- Caller must be a global administrator (the same check as retention) or the scheduler identity from §5.1.
- Input `{ jobs?: string[]; force?: boolean }`. Without `jobs`, runs every enabled job that is due (`lastStartedAt + everyMinutes <= now`). `force` ignores due times, for manual runs.
- Per job: take the lease with `UPDATE mdm.Job SET leaseUntil = now + 5 min, lastStartedAt = now WHERE name = @n AND (leaseUntil IS NULL OR leaseUntil < now)`; zero rows means another run has it, so skip. Run the job with the remaining share of the 200 s budget, write the outcome, release the lease.
- One job's failure is recorded and the next job still runs. `runJobs` returns every job's outcome, and fails (non-zero for the CLI, failed activity for a pipeline) only if a job failed, so the trigger's own failure email fires.
- Order: outbox first (latency matters), then retention.
- Each run writes one console log line per job, with the invocation id when readable, so the 1.1 error query finds failures.

**Jobs**
- **outbox:** reads `pending` events in id order, batches of 500. For each registered handler without a delivered row it calls the handler; success records `deliveredAt`, a throw records `attempts + 1`, `lastError` and a backed-off `nextAttemptAt` (1, 5, 15, 60 min, then hourly); after 10 attempts that delivery is `dead`. An event is `done` once every handler delivered it. E5 registers no handlers, so events go straight to `done`; tests register fake ones. E7 and E4b add theirs. A handler added later only sees events from then on.
- **retention:** today's `applyRetention` body, moved to a shared function both call. New retention categories `releases` and `outbox` join the existing three.
- **Release pruning** is the `releases` retention category inside the retention job, not a job of its own, so the manual `ops retention run` prunes releases too. It deletes releases published before the cutoff, always keeping each entity's latest release. Deleting a release removes its rows from `pub.[<model>_<entity>]` and its `mdm.Release` row, in batches. Off by default, like the other categories. This also limits the roadmap risk that sensitive attributes linger in old releases.
- **outbox cleanup:** the `outbox` retention category deletes `done` events older than the cutoff. Default policy 30 days, seeded by the migration (the only category with a default, since the table would otherwise grow without bound). `dead` events are never deleted automatically.

**Retention and pruning stay administrator-configurable** through the existing `setRetention` / `ops retention set` path; no new configuration surface.

### 5.4 Ops CLI and docs

- `npm run ops -- jobs show`: each job's due time, last outcome and result, plus outbox counts by state.
- `npm run ops -- jobs run [--job <name>] [--force]`: calls `runJobs`.
- `npm run ops -- jobs enable|disable <name>`.
- `npm run ops -- outbox retry <id|--dead>`: moves dead deliveries back to pending.
- `operations.md`: the scheduling section is rewritten around `runJobs` and the trigger S1 picked; retention's "run it from a scheduler" note points to it.
- `deploy.md`: the step that sets up the trigger.

### 5.5 Testing

- Integration tests on rayfin-local and local SQL Server: an event per kind, and none when the transaction rolls back (forced failure after emit); bulk import emits one per row; lease prevents a second concurrent run; budget exhaustion gives `partial` and the next run finishes; handler failure backs off and dead-letters after 10 attempts without resending to the handler that succeeded; release pruning keeps the latest release and deletes the rest past the cutoff; non-administrators are refused; the scheduler identity may call `runJobs` and is refused by every other Function.
- Unit tests for the due-time and backoff calculations.
- Fabric suite: one `runJobs` call succeeds as the deploying administrator.

## 6. Exit

- Every listed change writes an outbox event, proven by tests.
- On the test environment, `runJobs` runs on a schedule without anyone signed in at a laptop, or the fallback from S1 is documented and run once.
- Retention and release pruning run from that schedule.

## 7. Left to the builder

Exact column sizes, the JSON shape of `lastResult`, how the handler registry is wired (a plain array in `outbox.ts` is enough), batch sizes, and how retention's code is split for reuse.

## 8. Spike findings

Run on 2026-12-14 against dev (workspace `ca0903ad-…`, app item `fabric-mdm`) with a throwaway `ping` Function that returned the claims and context keys.

| Trigger | Result |
|---|---|
| Fabric scheduler on the user data functions item `fabric-mdm` (`71770216-…`, created by Rayfin) | **Does not work.** `ping` is listed and a schedule can be saved, but every run fails in 0 s with `WorkloadException: This feature is not supported`, without reaching the Function. The run is owned by whoever created the schedule. |
| Pipeline, Functions activity, type Fabric user data functions | **Does not work.** The call reaches the host and is refused with `BadRequest: Missing required header 'x-ms-rayfin-info'`. Rayfin Functions accept calls only through the app's BaaS endpoint. |
| `npm run ops` (Rayfin CLI cached sign-in, Entra token exchange) | **Works.** Claims: `email` (the signed-in user), `sub` (the Rayfin user id, stable), `idtyp` `fmi`, `appid`; no `oid`, `upn` or `azp`. |

- **Invocation id:** `ctx` does not expose one (keys: `getClaims`, `getSecret`, `getToken`, `getDataClient`, `user`, `claimsContract`, …). The client logs it (`[rayfin-functions] <name> invocationId=…`). `Outbox.invocationId` stays NULL.
- **Failures:** a thrown error reaches the caller as HTTP 500 `InternalError` without its message. `npm run ops -- jobs run` exits non-zero, so a scheduled task shows the failure.
- **Shortest interval:** not relevant, since neither Fabric trigger works; Windows Task Scheduler allows 1 minute.

**Pick: fallback 1.** `npm run ops -- jobs run` from a scheduled task every 5 minutes, as an account that is a global administrator in MDM. It arrives with that account's email, so it is a plain administrator call: no scheduler path, `MDM_SCHEDULER_ID` and Task 7 are dropped. Risk: the task depends on the account's cached sign-in (or `MDM_ENTRA_TOKEN`); if conditional access forces an interactive sign-in, jobs stop until someone signs in again, and `jobs show` shows when the last run started. Revisit when Rayfin offers app-level schedules or a service principal sign-in (E6).
