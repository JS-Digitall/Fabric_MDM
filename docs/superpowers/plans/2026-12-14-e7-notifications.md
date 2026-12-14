# E7 Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Change-request events reach approvers and requesters by email and a per-model Teams channel through an Eventstream custom endpoint and Fabric Activator.

**Architecture:** A new outbox handler `notify` (E5) resolves recipients, groups bulk actions into one summary, and POSTs one JSON event per recipient plus one per channel to the Eventstream custom endpoint. Per-model on/off lives in `mdm.NotificationSetting`; Activator rules are configured in Fabric.

**Tech Stack:** TypeScript, `mssql` 12, `@microsoft/fabric-user-data-functions`, vitest, React.

**Spec:** `docs/superpowers/specs/2026-12-14-e7-notifications-design.md`

## Global Constraints

- Keys and names only in messages: never attribute values or comment text.
- Never notify the actor. A model without an enabled `NotificationSetting` row sends nothing.
- POST timeout 10 s; a non-2xx answer or timeout throws, so E5 retries (1/5/15/60 min, dead after 10).
- Without `MDM_NOTIFY_EVENTSTREAM` the handler sends nothing and returns (delivery done).
- Functions code is checked by `tsc -b` (lint covers the frontend only). Write files with LF line endings.
- Migrations are append-only; v11 is new.

## Review Focus

1. A bulk submit whose rows commit while a dispatch runs: later rows must get a second summary, never be lost or sent singly.
2. A request in a scope only the requester and a global admin cover: the global admin is notified.
3. A decision with a note: one decided message, no separate comment message.
4. The Eventstream answering 401/500 or hanging: the delivery fails and retries; other handlers and later events are not blocked.
5. A model turned off after events were written: those events send nothing.

---

### Task 1: Migration v11 and shared types

**Files:** Modify `app/packages/functions/src/migrations/index.ts`, `app/packages/shared/src/mdm.ts`, `app/packages/frontend/src/mdm/security/ChangeLogTab.tsx`; Test `app/packages/tests/src/migrate.int.test.ts`.

**Produces:** `mdm.Outbox.actionId uniqueidentifier NULL`; `mdm.NotificationSetting (modelCode nvarchar(64) PK, enabled bit NOT NULL, changedBy nvarchar(254) NOT NULL, changedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME())`; `mdm.NotificationAction (actionId uniqueidentifier, kind nvarchar(30), coveredUpToId bigint NOT NULL, PK (actionId, kind))`; security-log action `'notifications'`; shared `NotificationSetting { modelCode: string; enabled: boolean; changedBy: string | null; changedAt: string | null }`; schema `getNotifications: { input: { input: { modelCode: string } }; output: Result<NotificationSetting> }`, `setNotifications: { input: { input: { modelCode: string; enabled: boolean } }; output: Result<NotificationSetting> }`.

- [ ] Test: migrate v11 creates both tables, the column and accepts action `'notifications'`. Run `npx vitest run --project int migrate` → FAIL, implement, → PASS.
- [ ] Commit `feat(notify): migration v11 and types`.

### Task 2: actionId on change-request events

**Files:** Modify `functions/src/mdm/outbox.ts`, `change-requests.ts`, `change-request-functions.ts`, `jobs.ts` (`OutboxRow.actionId: string | null`, dispatcher SELECT); Test `tests/src/outbox.int.test.ts`.

**Produces:** `emitForRequest(tx, kind, id, actor, actionId: string | null = null)`; `insertRequest` passes its `batchId`; `updateRequestRow(tx, id, change, by, actionId = null)`; `addComment(tx, id, author, body, actionId = null)`; `decideOne(..., actionId)`; `decideChangeRequest` uses `randomUUID()`, `decideChangeRequests` one id per call.

- [ ] Tests: a grid save of 2 rows → both `request.submitted` events share the batch id; a single submit → NULL; a decision with a note → decided and commented events share one id; a stand-alone comment → NULL. FAIL → implement → PASS.
- [ ] Commit `feat(notify): action ids on change-request events`.

### Task 3: Recipients and messages (pure)

**Files:** Create `functions/src/mdm/notify.ts`; Test `tests/src/notify.test.ts`.

**Produces:**
- `deciders(assignments: Assignment[], req: { modelCode; entityCode; scope: (string|null)[]; requestedBy: string }, scopeAttrs: ScopeAttrs): string[]` (emails, lower-case, sorted; global-admin fallback after removing the requester).
- `recipientsFor(kind, req, deciders, actor): string[]` per spec 5.2, actor removed.
- `NotifyMessage { id; audience: 'person' | 'channel'; to: string | null; kind; requestId: string | null; modelCode; modelName; entityCode; entityName; memberCode: string | null; actor; subject; link; occurredAt }`.
- `buildMessages(input: { eventId; kind; count: number; req (codes, names, requestId, memberCode); recipients: string[]; actor; appUrl; at }): NotifyMessage[]` — count 1 → single wording and deep link `#/requests/r/<id>`; count > 1 → summary wording and `#/requests` (approvers) or `#/requests/mine` (requester); one channel message for submitted/updated/decided.

- [ ] Tests: approver scoped to another scope value not included; requester excluded; global admin only as fallback; actor removed; commented by approver → requester, by requester → deciders; summary subject contains the count; no message field holds a value. FAIL → implement → PASS.
- [ ] Commit `feat(notify): recipients and message building`.

### Task 4: The notify handler and the Eventstream sender

**Files:** Modify `notify.ts`, `jobs.ts` (`runJobs` opts `handlers?: OutboxHandler[]`), `jobs-functions.ts`; Test `tests/src/notify.int.test.ts`, `tests/src/notify.test.ts`.

**Produces:**
- `eventstreamSender(connectionString: string): (msgs: NotifyMessage[]) => Promise<void>` — SAS token (HMAC-SHA256, 10 min), POST each to `https://<ns>/<entity>/messages?api-version=2014-01`, `AbortSignal.timeout(10_000)`, throw on non-2xx.
- `notifyHandler(db, opts: { send?: (m: NotifyMessage[]) => Promise<void>; appUrl: string }): OutboxHandler` named `'notify'`: ignores kinds outside spec 5.2, withdrawn, comments with an actionId, disabled models, missing request; bulk via `mdm.NotificationAction` (claim with an atomic MERGE/UPDATE, count events of the action and kind with id > covered).
- `runJobs` Function builds `notifyHandler` from `MDM_NOTIFY_EVENTSTREAM` / `MDM_APP_URL`; no connection string → `send` undefined → handler returns without sending.

- [ ] Unit: SAS signature for a known key/expiry matches a fixed value; sender throws on 500 (fake fetch).
- [ ] Int (fake `send`): submit → one message per decider + channel; model off → none; 3-row grid save → one summary per decider + one channel; decision with note to 3 requests in one call → one summary per requester, no comment messages; send throws → delivery pending with attempts 1; late batch row after a dispatch → second summary of 1.
- [ ] Commit `feat(notify): outbox handler and Eventstream sender`.

### Task 5: Settings Functions and UI toggle

**Files:** Create `functions/src/mdm/notify-functions.ts` (register in `function_app.ts`); Modify `frontend/src/mdm/security/SecurityScreen.tsx`, create `NotificationsToggle.tsx` + spec; `docs/api.md`; `tests/src/contract.test.ts`, `notify.int.test.ts`.

- [ ] Int: a model administrator turns notifications on and off, logged as `notifications`; a steward is refused.
- [ ] Frontend: the whole-model page shows a "Notify by email and Teams" switch for model admins; toggling calls `setNotifications`.
- [ ] Commit `feat(notify): per-model notification setting`.

### Task 6: Docs and Fabric check

**Files:** `docs/deploy.md` (step 9: Eventstream, Activator rules, secrets), `docs/operations.md` (Notifications), `CHANGELOG.md`, `rayfin/rayfin.yml` (declare `MDM_NOTIFY_EVENTSTREAM`, `MDM_APP_URL`), `tests/src/fabric/mdm.fabric.test.ts` (enable notifications on the test model, submit a request, run outbox, the `notify` delivery is done).

- [ ] Full unit + int suite green; `tsc -b` clean.
- [ ] Commit `docs(e7): notifications setup`.
