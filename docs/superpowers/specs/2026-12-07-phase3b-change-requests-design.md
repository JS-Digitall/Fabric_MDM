# Phase 3b: change requests with approval and comments

Phase 3 (Stewardship) ships in three pieces: 3a grid bulk edit (done, PR #5), **3b change requests** (this doc), 3c rollback. File attachments, first planned for 3b, move to phase 5: Rayfin storage policies are equality-only and cannot express "approvers in this row scope may read this file", and the storage service is not enabled in `rayfin.yml`.

## Intent

For entities set to `editMode = approval`, no change reaches the member until a second person approves it (master design 2a, B-13/B-14). Today those entities refuse every save with `notSupported`, so they are read-only. 3b makes them editable through change requests: someone proposes, an approver decides, and the requester and approver can discuss in comments on the request (B-17, without files).

What the master design already fixes:
- The member row holds only approved values. Read-only users and downstream consumers never see pending edits.
- No one approves their own request.
- API write-back (B-32) goes through the same validation and approval path as the UI.
- `mdm.MemberHistory.changeRequestId` links an approved change to its request.

What the user decided in this conversation:
- **Grain: one change request per member.** A grid "Save all" of 40 rows creates 40 requests.
- **Comments only, no files** (files move to phase 5).
- **Approach 1** (below).

## Goals, non-goals, anti-goals

- **Goals**
  - On approval entities, create, edit and status changes become change requests, from the detail form, the grid and the API.
  - Approvers see what would change (current vs proposed) and approve or reject. Reject needs a reason.
  - Requesters can edit or withdraw their open request.
  - Comments on a request.
  - An inbox: "Waiting for me" and "My requests".
- **Non-goals**
  - File attachments (phase 5).
  - Email, Teams or other notifications. The inbox and a count badge are the only signal.
  - Multi-step approval, approval rules per attribute, delegation of approval, deadlines and escalation.
  - Filtering or searching members by pending values.
  - Change requests on `direct` entities. Those keep saving directly, as today.
- **Anti-goals.** Any of these is a failure, even if the feature works:
  - A pending value is visible to someone who isn't the requester, an approver in scope or an administrator.
  - A change lands on the member without an approval by someone other than the requester.
  - The approval writes a member through code whose validation differs from a direct save.
  - The request Functions reveal whether a member or request exists to someone who can't see it (no existence oracle).

## Approaches (picked: 1)

1. **One `mdm.ChangeRequest` table plus `mdm.ChangeRequestComment`; approval replays the request through the existing write code.**
   - Proposed values are stored as JSON on the request.
   - On approve, they go through the same update, create and status code a direct save uses, writing the member and its history in one transaction.
   - No new per-entity tables, and one write path.
   - Cost: pending values are untyped JSON, so nothing can filter on them. Nothing needs to.
   - **Picked.**
2. **A pending shadow table per entity** (`[model].[entity_pending]`, from the same DDL generator). Pending values would be typed and filterable. But every schema change must keep two tables in step, and approval moves rows between tables. Heavier, for filtering no one asked for.
3. **A general workflow engine** (configurable steps, several approvers). Nothing asks for multi-step approval, so it's overbuilt.

## Design

### Who does what

| | Submit, edit and withdraw own requests | Approve or reject | See pending values and comment |
|---|---|---|---|
| requestor, steward, administrator | yes, in their write scope (requestor: see below) | — | their own requests |
| approver, administrator | — | yes, in their approve scope, never their own request | requests in their approve scope |
| readonly, everyone else | no | no | no |

- **Two new operations** are added to `authz.ts` `GRANTS`:
  - `submit`: requestor, steward, administrator.
  - `approve`: approver, administrator.
  - Scope groups come from role assignments exactly as for `read` and `write` (`scopeFor`).
- **Field rules apply to submitters as they do to writers today.**
  - For field policy, a requestor counts like a steward: write on non-sensitive attributes by default, and `AttributePermission` rows can grant or withhold write.
  - *My call:* the alternative was a separate "propose" permission per field, which nothing asks for.
  - Today `fieldPolicy` in `authz.ts` grants write only to `GRANTS.write` roles, and the designer's field-access options follow it. Both change so requestor can hold write.
- **On approval entities nobody writes directly, administrators included.** Steward and administrator rights turn into the right to submit.
- **On direct entities nothing changes.** Requestors stay read-only there.
- **"In scope" for an approver means both scopes (user's decision).** The approver's scope must cover both the member's current row scope and the proposed one, for everything: seeing the request in "Waiting for me", opening it, commenting and deciding.
  - A request that moves a member from region A to region B can only be handled by someone covering both regions, or by an administrator. This is a known limit, and it matches direct saves, where a steward also needs both regions to move a member.
  - The inbox filters on both stored scopes. Decide checks again against the member's live row scope.

### Data (migration version 3)

**`mdm.ChangeRequest`**

| Column | Notes |
|---|---|
| `id` | `uniqueidentifier` PK, `NEWID()` |
| `modelCode`, `entityCode`, `memberCode` | the member key. For a create, the proposed code. |
| `kind` | `create` \| `update` \| `status`, with a CHECK |
| `proposed` | `nvarchar(max)` JSON. `{ name?, values? }` for create/update (only the fields the requester changed), `{ status }` for status. |
| `baseVersion` | `int NULL`, the member version the request was made against. NULL for create. |
| `scope1..3` | the proposed row scope |
| `currentScope1..3` | the member's row scope when the request was made or last edited. Same as `scope1..3` unless the request moves the member. NULL for a create. |
| `state` | `pending` \| `approved` \| `rejected` \| `withdrawn`, with a CHECK |
| `revision` | `int`, starts at 1, +1 on each edit by the requester |
| `channel` | `ui` \| `grid` \| `api` |
| `batchId` | `uniqueidentifier NULL`, set on every request from one grid "Save all" |
| `requestedBy`, `requestedAt`, `updatedAt` | who asked, and when |
| `decidedBy`, `decidedAt` | NULL until approved, rejected or withdrawn |

- A **unique filtered index** on `(modelCode, entityCode, memberCode) WHERE state = 'pending'` enforces one open request per member. It also reserves the code of a pending create.

**`mdm.ChangeRequestComment`**

| Column | Notes |
|---|---|
| `id` | PK |
| `changeRequestId` | FK to the request |
| `author` | who wrote it |
| `createdAt` | when |
| `body` | `nvarchar(4000)`, not empty |

- Comments can't be edited or deleted: they are the evidence trail. *My call.*
- A reject reason and an optional approve note are stored as ordinary comments, written in the same transaction as the decision.

### Functions

All of them live in a new `change-request-functions.ts`. They take the usual `context(...)`, and all are added to `MdmFunctionsSchema` and the contract test list.

| Function | Input → output | Rules |
|---|---|---|
| `submitChangeRequest` | `{ modelCode, entityCode, kind, code, baseVersion?, name?, values?, status?, channel }` → `Result<ChangeRequestSummary>` | `submit` scope. Runs every check a direct save runs, under the requester's rights: validation, references, transitions, field rules, row scope (both current and proposed). Refused with `pending` if the member already has an open request. For a create, also refused if the code exists as a member. |
| `submitChangeRequests` | `{ modelCode, entityCode, rows: BatchRowInput[] }` → `Result<BatchSubmitResult[]>` | Grid. At most 500 rows, each in its own transaction, the same shape and error handling as `updateMembers`. Channel `grid`, one shared `batchId`. |
| `updateChangeRequest` | `{ id, expectedRevision, name?, values?, status? }` → `Result<ChangeRequestSummary>` | Requester only, pending only. Re-runs the submit checks. Moves `baseVersion` to the member's current version (that's how a stale request is brought up to date). `revision` +1. |
| `withdrawChangeRequest` | `{ id, expectedRevision }` → `Result<ChangeRequestSummary>` | Requester only, pending only. |
| `decideChangeRequest` | `{ id, expectedRevision, decision: 'approve' \| 'reject', comment? }` → `Result<ChangeRequestSummary>` | `approve` scope covering both the member's current row scope and the proposed one. Not the requester. `comment` required for reject. Approve is described below. |
| `decideChangeRequests` | `{ items: { id, expectedRevision }[], decision, comment? }` → `Result<BatchDecideResult[]>` | The inbox "Approve selected" / "Reject selected". At most 500, each in its own transaction, at the revision the caller last listed (passed per id). |
| `listChangeRequests` | `{ view: 'toDecide' \| 'mine', state?, modelCode?, entityCode?, batchId?, after?, pageSize? }` → `{ rows: ChangeRequestSummary[], nextCursor }` | `toDecide` shows pending requests in the caller's approve scope, minus their own. `mine` shows the caller's requests in any state. Summaries carry no values. |
| `getChangeRequest` | `{ id }` → `ChangeRequestDetail \| null` | Visible to the requester, approvers in scope and administrators. Otherwise `null`, the same answer as a missing id. |
| `addChangeRequestComment` | `{ id, body }` → `Result<Comment>` | Anyone who can see the request, while it is pending. |

- **`ChangeRequestSummary`:** id, member key, kind, state, revision, requestedBy/At, decidedBy/At, channel, batchId, and `stale` (true when `baseVersion` ≠ the member's current version).
- **`ChangeRequestDetail`:** the summary plus:
  - `current`: the member now, masked; `null` for a create.
  - `proposed`: masked the same way.
  - `changedFields`;
  - `comments`.

**Approve, step by step (one transaction):**
1. Lock the request. It must be pending at `expectedRevision`.
2. Lock the member row and check the approver's scope.
3. If `baseVersion` ≠ the member's version, refuse with `conflict` ("The member changed since this request was made"). The request stays pending and shows as stale. The requester can update it, or the approver can reject it.
4. Replay through the shared write code with **the data checks re-run** and **the rights checks skipped**:
   - Re-run: validation against the current schema, references, transitions, code uniqueness for a create.
   - Skipped: field rules and the requester's scope. They were checked at submit.
   - This is how an approval still applies after the requester has lost access. The approver's own scope is what's checked at decide time.
   - If the data checks fail (for example an attribute was removed, or a referenced member was retired), the approve is refused with those errors. The approver can then reject.
5. Write the member and a `MemberHistory` row with `changeRequestId`, `channel` = the request's channel, and `changedBy` and `modifiedBy` = the requester.
6. Set the request to `approved`, with decider and time, and add the optional comment.

The shared write code (`updateOne` and the body of `createMember`) is split so the rights checks and the write are separate steps, called inside a transaction the caller owns. Direct saves call both steps; approve calls only the write step. `setMemberStatus` and the status path reuse the existing `TRANSITIONS`.

**Existing write Functions on approval entities.** `createMember`, `updateMember`, `updateMembers` and `setMemberStatus` refuse with a new error code `approvalRequired`: "This entity needs approval; submit a change request". This replaces `notSupported`.
- API callers use `submitChangeRequest`. That is the same validation and approval path B-32 asks for.
- *My call:* the alternative was routing these Functions silently into requests. That would hide from API callers that nothing was saved.

**Reads.**
- `queryMembers` and `getMember` add `pending: boolean` to `MemberRow` on approval entities: an `EXISTS` on an open request. It carries no values.
- `getMemberHistory` adds `changeRequestId` and `approvedBy` to `HistoryEntry` when present.

**Masking.**
- In `current` and `proposed`, a field the viewer can't read is masked. It's judged by the viewer's field policy against both the current and the proposed row scope, and it is unreadable if either hides it.
- In the diff, a masked field the request changes shows as "changed (hidden)". The approver can still decide. *My call:* a masked change shouldn't block a decision, but it must be visible that something changed.

**Entity settings.** In the designer, switching an entity from `approval` to `direct` is refused while it has open requests ("N change requests are still open"). *My call:* otherwise pending changes would sit there with no path to apply them.

### Screens

- **Member detail on an approval entity.**
  - The primary action reads "Submit for approval" instead of "Save". The status buttons and "New member" submit `status` and `create` requests.
  - When the member has an open request:
    - A "Change pending" banner, with a link to the request for people who can see it.
    - For the requester, the form shows their proposed values, and "Update request" / "Withdraw" replace Submit.
    - For everyone else, the form is read-only while the request is open.
- **Grid on an approval entity.**
  - "Save all" reads "Submit N for approval" and calls `submitChangeRequests`. The results show per row, as in 3a.
  - Rows with an open request show a "pending" marker and are read-only (icon and text, not colour only).
- **"Change requests" in the main navigation,** with a count of "Waiting for me".
  - **Tabs:** Waiting for me / My requests. A list with member, entity, kind, requester, age and a stale marker; filters by entity and state.
  - In "Waiting for me", checkboxes with "Approve selected" / "Reject selected" (reject asks for one reason, used for all). Rows from one grid save can be shown together through `batchId` ("12 from one save · select all").
- **Request detail** (its own route, e.g. `#/requests/:id`):
  - Header: member, kind, state and requester.
  - A field-by-field table: field | current | proposed, with only changed fields shown by default and "show all" to see the rest. "Changed" is marked with text, not colour only.
  - Comments thread with an add box (pending only).
  - Actions by role: Approve / Reject (reject opens a reason dialog), or Edit (opens the member form with the proposed values) / Withdraw.
  - The approve buttons are hidden on your own request. The server refuses anyway.

Sketch of the request detail:

```
Customer C-1042 · Update · Pending · requested by anna@ · 2 h ago     [Reject] [Approve]
⚠ The member changed since this request was made          (only when stale)

Field          Current            Proposed
Name           Müller GmbH        Müller GmbH & Co. KG    ● changed
Credit limit   10.000             12.500                  ● changed
Tax id         (hidden)           changed (hidden)
───────────────────────────────────────────────
Comments
  anna@  2 h ago   New contract, see CRM case 4711.
  [ Add a comment …                              ] [Comment]
```

- **Codes are not secret.** A create request whose code is already a member, or already reserved by a pending create, is refused with `duplicate`, even when the existing one is out of the submitter's scope. This is the same as `createMember` today. "No existence oracle" covers request ids and member contents, not codes. *My call, following existing behaviour.*
- **Scope attributes changed in the designer** while requests are open: changing which attributes define row scope is refused while the entity has open requests, the same rule as switching `approval` → `direct`. Otherwise the stored request scopes would go stale. *My call.*

## Constraints

- **No existence oracle** (for request ids and member contents; see "Codes are not secret"). For an id the caller can't see, `getChangeRequest`, decide, update and withdraw give the same answer as for a missing one.
- **Concurrency is enforced by the database,** not only by checks in code:
  - the unique filtered index (one open request per member);
  - `expectedRevision` on every request state change, so an approver never approves text they didn't see;
  - `baseVersion` against the member version.
- **Functions limits** 4 MB / 240 s: at most 500 rows per batch Function, and the client splits larger saves (the 3a `chunk`).
- **Accessibility:** pending, changed, hidden and stale states are shown with text or an icon, not colour only. Dialogs use the kit `Dialog`.
- **Line endings LF;** UI built from the `@/ui` kit following `DESIGN.md`.
- **Tests:** an integration test per security rule:
  - a request moving a member from A to B is hidden from, and can't be decided by, an approver of only A or only B;
  - self-approval refused;
  - an out-of-scope approver gets the same answer as a missing id;
  - readonly users see neither values nor requests;
  - the approval applies after the requester lost access;
  - a stale request is refused on approve;
  - one open request per member, including two submits racing;
  - a hidden field shows "changed (hidden)";
  - `approvalRequired` on the old Functions.

## Left to the builder

- Component split, route names, and the exact SQL and indexes beyond the unique filtered one.
- How `updateOne` and `createMember` are split into a rights step and a write step.
- The shape of `BatchSubmitResult` and `BatchDecideResult`, beyond "per row: code or id, ok, errors, and the request summary".
- Paging details and when the navigation badge refreshes.
- Test layout.
