# E12: Lock and commit (design)

Date: 2026-12-16. Fourth epic of 2.0 "MDS parity" ([roadmap](2026-12-14-roadmap-design.md), section 5). Closes B-12. Decisions marked **(PO)** were made by the human product owner; everything else is a call open to correction.

## 1. Intent

MDS teams freeze a version of their master data at period end: in a *locked* version only model administrators may still change data (to fix the last issues), and *committing* makes the version the official one. Fabric MDM has no version copies; published releases are already fixed snapshots (roadmap). E12 adds the freeze and the "this is final" step on top of releases: a model is locked, cleaned up by administrators, and committed as one numbered model version made of a release of every entity and hierarchy, then reopens for normal work.

## 2. Goals, non-goals, anti-goals

**Goals**
- Model administrators lock and unlock a whole model **(PO)**.
- While locked, only model administrators change member data; everyone else's writes and change-request submissions and approvals are refused.
- Commit publishes every entity and hierarchy of the model as one model version (number, label, who, when), then unlocks.
- Commit is refused unless every entity with business rules is fully validated and free of warnings **(PO)**.
- The lock state and versions are visible in the app, the API and the Eventstream; downstream can select everything belonging to one version.

**Non-goals (this epic)**
- Version copies, branching, or editing an older version.
- Locking single entities **(PO: whole model)**.
- A committed state that stays read-only: commit reopens the model (see decision 4).
- Locking catalog design (attributes, rules, hierarchies): the Designer is administrator-only already.
- Scheduled or automatic locks.

**Anti-goals**
- Any write path that skips the lock (form, grid, import, API, change-request approval, rollback, status change, MDS apply, config import of reference data).
- A write that slips in between the lock check and the lock (race).
- A half-committed version: some releases written, no version recorded, or the model left locked by a failed commit.
- A committed version that contains members with warnings, or an entity with rules validated against outdated rules.

## 3. Decisions

**(PO), 2026-12-16**
1. **Whole model**, not single entities.
2. **Commit blocks on warnings**: refused while any member of an entity with enabled rules has warnings or is not validated, or while that entity's rules changed since its last "validate all".
3. **Approach A**: lock flag on the model checked at the shared write points; commit is one action in one transaction.

**Calls (open to correction), stated to the PO before writing**
4. Commit reopens the model (no permanent read-only state); unlock without commit aborts a lock.
5. While locked, model administrators may still write, validate and publish; open change requests stay open; only model administrators may submit or approve.
6. Lock state is shown in a banner and in the catalog; lock, unlock and commit emit Eventstream events.

## 4. Approaches

| | How | Trade-off |
|---|---|---|
| **A (chosen, PO)** | `mdm.Model` lock columns; the lock is checked inside each write's transaction at the shared write points; `commitModel` validates preconditions, publishes all entities and hierarchies, records the version and unlocks in one transaction | All-or-nothing, reuses E9 and E10 publication; a very large model must publish within one Function call (each publish is one set-based insert; to be confirmed by the go-live load test) |
| B | Same lock; commit as a client-driven job (one publish per call, then a seal step) | No time limit; a half-committed state to recover from |
| C | Lock by temporarily removing write roles | Rewrites access, muddies the security log, easy to leave broken |

## 5. Design

### Who

"Model administrator" means a model-wide administrator assignment (the check E10 uses: `canManage(adminReach(caller), model, null)`), plus global administrators as today. Entity-only administrators count as non-administrators for E12.

### Lock state

- `mdm.Model` gains `lockedBy nvarchar(254) NULL`, `lockedAt datetime2(3) NULL`, `lockNote nvarchar(500) NULL` (migration 18).
- `lockModel({ modelCode, note? })`, `unlockModel({ modelCode })`: model administrators. Locking a locked model or unlocking an open one is refused with a field error. Each writes a security-log entry (actions `lock`, `unlock`) and an outbox event (`model.locked`, `model.unlocked`).
- `ModelDto` gains `lock: { by: string; at: string; note: string | null } | null`. Versions are listed by their own Function (below).

### Write guard

- One helper, e.g. `assertOpen(tx, modelCode, caller)`, reads the model row **inside the write's transaction** with an update lock (`UPDLOCK, HOLDLOCK` or equivalent) and refuses with `Refusal` `fe(null, 'locked', 'Model {model} is locked by {by} since {at}')` unless the caller is a model administrator. `lockModel` takes the same row lock, so a lock and a write serialise.
- Called as the **first statement** of every member-write transaction, so the lock order is always model row, then member rows: `insertMember`, `writeUpdate`, the status change, rollback, import commit, change-request submit, update and approve (decide). MDS apply and config import of reference data both go through the `importMembers` Function, so the import guard covers them. The plan names each call site; a test per path proves it.
- `lockModel`, `unlockModel` and `commitModel` take the model row lock themselves and do not call the guard. A refused write is not written to the security log (refusals never are). *(Builder check, my call.)*
- Not guarded: reads, `validateMembers` (it only writes validation status; administrators-only anyway), catalog design Functions, publication (administrators-only), retention.

### Commit

`commitModel({ modelCode, label?: string })`, model administrators, one transaction:

1. The model is locked (else refused: "Lock the model before committing").
2. For **every** entity: no non-retired member with `validationStatus` `warnings` (stored warnings can outlive a deleted rule). For each entity with at least one enabled business rule and at least one non-retired member, also: no member `notValidated`, and not `rulesChangedAt > rulesValidatedAt` (or validated null). An empty entity passes. Refused with one field error per entity naming it and the count ("{entity}: 12 members with warnings", "{entity}: rules changed since the last validate all"). *(Builder check, my call.)*
3. Every hierarchy of the model can be published (no sensitive step attribute), and no entity's or hierarchy's `pub` table name is held by another object; else refused, one field error per object. All checks in steps 1–3 run before anything is written, and all errors are returned together.
4. Insert the version row (step 5's table) first, then publish every entity (including empty ones, so the version is complete) and every hierarchy of the model, in code order, with the existing publish code refactored to run inside the caller's transaction; each release gets the version number. Lock order: model row, then release rows. Standalone `publishEntity`/`publishHierarchy` never take the model row lock, so the two cannot deadlock. Each publish still emits its own release event as today. *(Builder check, my call.)*
5. The version table: `mdm.ModelVersion` (modelCode, number per model starting at 1, label nvarchar(200) NULL, committedBy, committedAt; PRIMARY KEY (modelCode, number)).
6. Unlock; security-log entry `commit`; outbox event `model.committed` (version number in `version`).

`mdm.Release` and `mdm.HierarchyRelease` gain `modelVersion int NULL` (null for releases published outside a commit). `ReleaseDto` and `HierarchyReleaseDto` expose it.

### Downstream

- `listModelVersions({ modelCode })` → `{ number, label, committedBy, committedAt, releases: { kind: 'entity' | 'hierarchy'; code: string; releaseNumber: number }[] }[]`, newest first; any role that can see the model.
- A `pub.ModelVersion` table (modelCode, versionNumber, label, committedBy, committedAt, kind, code, releaseNumber), one row per release of each version, written by commit, so OneLake consumers can join a version to the release tables. Its name has no underscore, so it cannot collide with `pub.<model>_<object>` tables.
- Retention: a release that belongs to a model version is never pruned by the `releases` policy (an official version must stay complete). Documented.

### UI

- Model page: "Lock", "Unlock" and "Commit" for model administrators; Commit opens a dialog with an optional label and shows the refusal list when preconditions fail.
- A banner on every page of a locked model: "Locked by {by} since {at}" plus the note; for non-administrators, editing controls (form save, grid edit, import, submit, approve) are disabled with that reason. The server still enforces it.
- Model page lists versions (number, label, who, when).

### Docs

`docs/api.md` (lock state, refusal code `locked`, the three Functions, versions, events), `docs/operations.md` (period-end procedure: lock, validate all, fix, commit), CHANGELOG.

## 6. Testing

- Unit: commit precondition evaluation from counts; refusal messages.
- Integration: lock/unlock/commit permissions; each write path refused for a steward while locked and allowed for a model administrator (form create/update, grid batch, import, status, rollback, CR submit, CR approve); a write racing a lock (start a write transaction, lock from another connection, the write commits first or is refused, never both "locked" and written after); commit refused for warnings, `notValidated` members in a ruled entity, stale validation, sensitive hierarchy, unlocked model; a successful commit gives every entity and hierarchy a release carrying the version, writes `pub.ModelVersion`, unlocks, emits `model.committed`; a failing publish mid-commit leaves no releases, no version and the model still locked; retention keeps versioned releases.
- Frontend: banner and disabled controls, lock/unlock/commit buttons, commit dialog with refusal list, versions list.

## 7. Left to the builder

Exact refusal wording beyond the templates above, the outbox payload columns for model events, how publish code is refactored to share a transaction, and where the buttons sit on the model page.
