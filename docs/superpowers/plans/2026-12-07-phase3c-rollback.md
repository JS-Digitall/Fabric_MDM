# Phase 3c: Rollback and README Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stewards restore a member to an earlier version from its history, applied as a new change. On approval entities it goes through a change request. The repository gets a proper README.

**Architecture:**
- A new `rollbackMember` Function reads the history snapshot and keeps only the fields that differ from today. It then replays them as an ordinary edit through the existing check/write steps (direct entities) or the submit path (approval entities), with channel `rollback`.
- Migration 4 records `restoredFrom` on history rows and requests.
- The member history UI gets "Restore this version" with an inline preview and confirm.
- The README is rewritten in the Fabric Powertools style.

**Tech Stack:** TypeScript, Rayfin Functions (`udf.func`), mssql / SQL Server, React 19, Vitest + Testing Library + vitest-axe.

**Spec:** `docs/superpowers/specs/2026-12-07-phase3c-rollback-design.md`

## Global Constraints

- **Rollback restores** `name` and attribute values only, never `status`. Attributes that are not in the snapshot (added later) keep their current value. Snapshot keys for attributes that no longer exist are ignored.
- **Only differing fields are sent** as the edit's `given` fields. If none differ, the result is `invalid` with the message exactly `Nothing to change`.
- **A differing field the caller can't write** refuses the whole rollback, with the normal `forbiddenField` errors. Nothing is ever applied in part.
- **No existence oracle:** an unknown member, an out-of-scope member and an unknown `toVersion` all give the same `Forbidden:` error.
- **Direct entities** need `write` scope, write history with channel `rollback`, and set `restoredFrom = toVersion`.
- **Approval entities** need `submit` scope and create an `update` change request with channel `rollback` and `restoredFrom = toVersion`. Approving it writes history with channel `rollback` and the same `restoredFrom`.
- **Copy:**
  - action `Restore this version`;
  - history label `Rolled back to version {n}`;
  - request header `Rollback to version {n}`.
- **Code style:** LF line endings; UI only from `@/ui`, following `DESIGN.md`; changed states are not colour-only; no new dependency.
- **Contract:** `rollbackMember` goes into `MdmFunctionsSchema` and into `MDM_FUNCTION_NAMES`. Rebuild with `npm run -w rayfin-functions build`.
- **Integration tests:** `npm run test:int` wipes the local dev DB; the controller restores the developer's admin role afterwards.
- **README and screenshots:** no real client data, tokens, or email addresses other than `@example.com` sample users.

## Review Focus

- **A hidden attribute that differs between the snapshot and today.** The rollback is refused with `forbiddenField`, the hidden value is not returned, and nothing changes. → Task 1 test.
- **A hidden attribute that is the same in both.** The rollback still applies, because unchanged hidden fields aren't sent. → Task 1 test.
- **A rollback to a version whose reference target has since been retired.** Refused with `reference`, member unchanged. → Task 1 test.
- **A rollback while the member has an open change request.** It gets `pending` on approval entities; on direct entities this can't happen. → Task 1 test.
- **Restore on the newest version, or on a retired member.** No action is offered in the UI, and the server refuses. → Task 1 and Task 2 tests.

---

### Task 1: `rollbackMember` Function and migration 4

**Files:**
- Modify: `app/packages/functions/src/migrations/index.ts`. Add version 4:
  - `ALTER TABLE mdm.MemberHistory ADD restoredFrom int NULL`;
  - `ALTER TABLE mdm.ChangeRequest ADD restoredFrom int NULL`;
  - replace the `ChangeRequest.channel` CHECK so it allows `('ui','grid','api','rollback')`. Find the system-named constraint through `sys.check_constraints` in dynamic SQL, drop it, and add `CK_ChangeRequest_channel`.
- Modify: `app/packages/shared/src/mdm.ts`:
  - `HistoryEntry.restoredFrom: number | null`;
  - `ChangeRequestSummary.restoredFrom: number | null`, with `channel` gaining `'rollback'`;
  - `export type RollbackResult = { applied: MemberRow } | { request: ChangeRequestSummary }`;
  - schema entry `rollbackMember: { input: { input: MemberKey & { toVersion: number; expectedVersion: number } }; output: Result<RollbackResult> }`.
- Modify: `app/packages/functions/src/mdm/member-core.ts`:
  - `Channel` gains `'rollback'`;
  - `writeHistory`, `writeUpdate` (and `insertMember` only if needed for the signature) gain a trailing `restoredFrom: number | null = null` parameter;
  - add `loadSnapshot(rq, meta, code, version): Promise<{ name: string | null; values: Record<string, unknown> } | null>`, which reads `mdm.MemberHistory`.
- Modify: `app/packages/functions/src/mdm/change-requests.ts`: `insertRequest` gains `restoredFrom`, and `RequestRow` and `toSummary` carry it.
- Modify: `app/packages/functions/src/mdm/change-request-functions.ts`:
  - register `rollbackMember`;
  - the approve replay passes `row.restoredFrom` to `writeUpdate`;
  - `submitOne` gains an optional `restoredFrom`.
- Modify: `getMemberHistory` in `member-functions.ts` to return `restoredFrom`.
- Modify: `app/packages/tests/src/contract.test.ts` to add `'rollbackMember'`.
- Test: create `app/packages/tests/src/rollback.int.test.ts`, with a setup like `change-requests.int.test.ts`:
  - Customer scoped by region, with a sensitive attribute `taxId` (steward `write` via `setFieldAccess`, a second steward `stewardNoTax` with `none`);
  - `steward.emea`, `reader`, `admin`;
  - a second entity `Supplier` switched to approval, with `requestor.emea` and `approver.emea`.

**Interfaces:**
- Consumes:
  - `context`, `inTx`, `checkUpdate`, `writeUpdate`, `editMember`, `maskMember`, `fail`, `fe`, `ok` (member-core);
  - `submitOne`, `propose` (change-request-functions);
  - `scopeFor`, `readableIn` (authz).
- Produces: `rollbackMember`, the shapes above, and `HistoryEntry.restoredFrom`, which Task 2 uses.

**Algorithm (decided):**
1. `c = context(ctx, model, entity, 'read')`.
2. Read the live row within `c.scope` (`readRow`). Load the snapshot for `toVersion`. If either is missing, or `toVersion >= live.version`, throw `Forbidden: rollback on {model}.{entity}.{code}`.
3. Work out the edit:
   - `name` is included if `snapshot.name !== live.name`;
   - `values` = each current attribute whose snapshot key exists and whose value differs (compare with the same canonical form `toMember` produces: decimals as strings, dates as `YYYY-MM-DD`).
   - If nothing differs → `fail([fe(null,'invalid','Nothing to change')])`.
4. **Direct entity:** require `write` scope (as `writeContext` does). Then, in `inTx`, `checkUpdate(tx, c, code, expectedVersion, values, editMember({ name?, values }), true)` and `writeUpdate(..., channel 'rollback', null, toVersion)`. Return `{ applied: masked row }`.
5. **Approval entity:** require `submit` scope. Then `submitOne(c, 'update', code, expectedVersion, { name?, values }, 'rollback', null, toVersion)`. Return `{ request }`.

- [ ] **Step 1: Write failing integration tests** in `rollback.int.test.ts`:
  - **Restore v1 after two edits.** `steward.emea` restores `E1` to v1. The result has `applied.version === 4`, and the values equal v1 for name and the attributes. History v4 has `channel: 'rollback'` and `restoredFrom: 1`. Status is unchanged (also after a status move in between).
  - **Attribute added after v1** (added with `addAttribute` after the edits, then given a value) keeps its value.
  - **No difference:** restoring a version equal to today gives `['null:invalid']` with message `Nothing to change`.
  - **Hidden field that differs:** `stewardNoTax` restores to a version whose `taxId` differs → `['taxId:forbiddenField']`. The member is unchanged and the response contains no taxId value.
  - **Hidden field that is the same:** when `taxId` is equal, `stewardNoTax` succeeds.
  - **Retired reference:** the referenced Region is retired via `sqlAdmin` after v1 → `['region:reference']`.
  - **Stale `expectedVersion`** → `['null:conflict']`.
  - **No existence oracle:** `toVersion` 99, `toVersion` = the current version, an unknown code, and an out-of-scope (APAC) member for `steward.emea` all reject with the same `/Forbidden/` message shape. `reader` rejects too.
  - **Retired member** → `['status:transition']` (the existing "Retired members are read-only").
  - **Approval entity:**
    - `requestor.emea` restores Supplier `S1` to v1. The result is `request` with `channel: 'rollback'`, `restoredFrom: 1`, `kind: 'update'`, and `S1` is unchanged.
    - `approver.emea` approves. History has `channel: 'rollback'`, `restoredFrom: 1` and `changeRequestId`.
    - A second rollback while a request is open → `['null:pending']`.
- [ ] **Step 2: Run** `npm run test:int -- rollback` (from `app/`). Expected: FAIL (`rollbackMember` is undefined).
- [ ] **Step 3: Implement** migration 4, the shared types, the member-core changes and `rollbackMember`.
- [ ] **Step 4: Run** `npm run -w rayfin-functions build && npm run test:int && npm run typecheck`. Expected: all PASS, with the existing change-requests and members tests unchanged.
- [ ] **Step 5: Commit** `feat(3c): rollbackMember restores a member version as a new change`.

---

### Task 2: Restore in member history, rollback labels

**Files:**
- Modify: `app/packages/frontend/src/mdm/MemberDetail.tsx` (history section, around the `RevisionTable` near line 325) and `MemberDetail.spec.tsx`.
- Modify: `app/packages/frontend/src/mdm/requests/RequestDetail.tsx` (header) and `RequestDetail.spec.tsx`.
- Modify: the frontend fixtures/mocks, adding `restoredFrom: null` wherever a `HistoryEntry` or `ChangeRequestSummary` is built.

**Interfaces:**
- Consumes: `rollbackMember` and `HistoryEntry.restoredFrom` (Task 1).
- **Where it shows:** "Restore this version" appears on every history entry whose `version < member.version`, when:
  - the member isn't retired;
  - the member has no `pending` request;
  - and `entity.editMode === 'direct' ? entity.canWrite : entity.canSubmit`.
- **Preview:** clicking it opens an in-place preview (house `InlineConfirm` or the same pattern), listing per changed field `Field: current → restored`. Name comes first, then attributes in display order. Attributes listed in that entry's `masked` or the member's `masked` are left out, and so are attributes missing from the snapshot.
  - If nothing differs, show the text `Nothing to change` and no confirm.
  - Confirming calls `rollbackMember` with `expectedVersion: member.version`.
- **On `{ applied }`:** reload the member and history (existing `applySaved` path), and show a notice `Restored version {n}`.
- **On `{ request }`:** show the 3b "Submitted for approval" state with the link to the request.
- **Errors:** shown as the form shows them; on `conflict`, the existing reload notice.
- **Labels:**
  - a history entry with `restoredFrom` shows `Rolled back to version {n}` next to its channel;
  - RequestDetail shows `Rollback to version {n}` in the header when `restoredFrom` is set.

- [ ] **Step 1: Write failing tests:**
  - `MemberDetail.spec`:
    - the newest entry has no Restore action, older entries do;
    - a retired member, a read-only user, and a member with `pending` show none;
    - clicking Restore lists `Segment: Enterprise → SMB` and hides a masked field;
    - confirming calls `rollbackMember` with `{ code, toVersion: 1, expectedVersion: 3 }`, then reloads history;
    - on an approval entity, `{ request }` shows "Submitted for approval";
    - an entry with `restoredFrom: 1` reads `Rolled back to version 1`;
    - `axe` reports no violations.
  - `RequestDetail.spec`: the header shows `Rollback to version 2` when `restoredFrom: 2`.
- [ ] **Step 2: Run** `npm test -- MemberDetail RequestDetail` (from `app/`). Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(3c): restore a member version from history`.

---

### Task 3: README, banner, screenshots, product status

**Files:**
- Rewrite: `README.md` (repo root).
- Create: `docs/images/banner.svg`, and screenshots `docs/images/*.png` (3–5).
- Modify: `PRODUCT.md`, the status line (phase 3 complete).
- Reference for style: `https://github.com/JS-Digitall/Fabric_Powertools` README (centered banner, badges, one-line pitch, quick links, "Who it is for" table, "Words used" glossary in `<details>`, Quick start, "What's inside" sections with screenshots, Security, Troubleshooting table, "Known limits" in `<details>`, For developers, footer). Do **not** copy its content; write about Fabric MDM.

**Content requirements (decided):**
- **Pitch:** open-source master data management as a Microsoft Fabric App, replacing SQL Server MDS with the same mental model.
- **Badges:** licence (check for a LICENSE file first; omit the badge if there is none), Node version from `app/package.json` `engines` (or omit), status "phase 3 of 6", and a "runs on Rayfin / Fabric Apps (preview)" badge.
- **Status:** phases 0–3 done (local, on rayfin-local and SQL Server); not yet deployed to Fabric (phase 5). Include the roadmap table from the master design (§8) with ✅ on 0–3.
- **Who it is for:** stewards, administrators, approvers/requestors, readers, matching `PRODUCT.md` users and the five roles.
- **Words used:** model, entity, attribute, member, reference entity, row scope, steward, change request, approval entity, history, rollback.
- **Quick start:** summarise `docs/dev-setup.md` (prerequisites, install, local SQL Server, migrations, `npm run dev`, sign-in), and link to it for detail. Don't invent steps; every command must exist in `app/package.json` or `docs/dev-setup.md`.
- **What's inside:**
  - designer (models, entities, attributes, scope dimensions, approval switch);
  - members (search, filter, sort, lifecycle, detail form);
  - grid bulk edit (Save all, Excel paste with German formats);
  - change requests (inbox, approve/reject, comments, rules: no self-approval, both regions);
  - history and rollback;
  - security (five roles, entity/attribute/row scope, sensitive fields, audit log, delegated admin).
  - Each section is one short paragraph or 3–5 bullets; screenshots where available.
- **Security model:**
  - Functions are the only path to the database (app identity);
  - every call checks role, entity, row scope and field rules server-side;
  - no existence oracle;
  - pending changes are visible only to the requester, approvers in scope and admins;
  - history is append-only;
  - link `docs/superpowers/specs/2026-12-06-fabric-mdm-design.md`.
- **Troubleshooting:** 4–6 rows drawn from `docs/dev-setup.md` and real error messages in the code (e.g. `This entity needs approval; submit a change request`, `Someone else changed this member`, `A change is already pending for this member`).
- **Known limits:**
  - local only until phase 5;
  - no import/export yet (phase 4);
  - no attachments (phase 5);
  - no notifications;
  - one approval step;
  - rollback per member only.
- **For developers:**
  - the exact commands from `app/package.json` (`dev`, `typecheck`, `build`, `lint`, `test`, `test:int`), noting that `test:int` resets the local DB;
  - the repo layout (`app/packages/{frontend,functions,shared,tests}`, `docs/`);
  - the design, plans and `DESIGN.md` links;
  - the commit and branch conventions if documented.
- **Banner** `docs/images/banner.svg`:
  - a simple wide SVG (about 1280×320) in the app's own palette from `app/packages/frontend/src/global.css` tokens;
  - the product name "Fabric MDM" and the tagline;
  - no Microsoft logos;
  - text as real `<text>` with a system font stack.
- **Screenshots:** start the app per `docs/dev-setup.md` and seed a small sample model with `@example.com` users, through the app or the test helpers. Capture 3–5 screens with Playwright at about 1440 wide:
  - designer;
  - member grid with edits;
  - member detail with history and Restore;
  - change request inbox;
  - request detail.

  If the app can't be started or signed in to in your environment, write the README without screenshots, keep image references out (no broken links), and report it.

- [ ] **Step 1:** Read `docs/dev-setup.md`, `app/package.json`, `PRODUCT.md`, `DESIGN.md`, the master design §8, and check for `LICENSE`.
- [ ] **Step 2:** Write the banner and README. Check every relative link resolves (`test -e` each path) and every command exists.
- [ ] **Step 3:** Screenshots (or report why not).
- [ ] **Step 4:** Update the `PRODUCT.md` status line.
- [ ] **Step 5: Run** from `app/`: `npm run typecheck && npm run lint && npm test`. Expected: PASS (docs-only change; nothing should break).
- [ ] **Step 6: Commit** `docs(3c): README in the Powertools style, banner and screenshots`.
