# Phase 3c: rollback and README (short design)

Phase 3 (Stewardship) ships in three pieces: 3a grid bulk edit (PR #5), 3b change requests (PR #6), **3c rollback** (this doc). The user also asked for a proper repository README in this step, modelled on the Fabric Powertools README.

## Intent
- **Rollback.** Stewards can put a member back to an earlier version from its history (B-14). The master design says rollback is "applied as a new change": nothing is deleted, and history gains a new entry with channel `rollback`. That channel already exists in `mdm.MemberHistory` but is unused.
- **README.** The current README is 10 lines and says "phase 1 done". It should explain the product to someone landing on the repository, the way the Powertools README does.

## Goals, non-goals, anti-goals
- **Goals**
  - A "Restore this version" action on older history entries. It shows what would change and asks for confirmation.
  - The rollback applies directly on direct entities, and becomes a change request on approval entities.
  - History and requests show which version was restored.
  - A README covering:
    - pitch, status and badges;
    - who it is for, quick start, and what's inside;
    - security model, troubleshooting, and a developer section;
    - a banner and screenshots.
- **Non-goals**
  - Rollback per release (B-12 releases are in phase 5; per-release rollback comes with them).
  - Rolling back status: lifecycle moves stay with the status buttons.
  - Rolling back several members at once.
  - Undoing a whole grid save.
- **Anti-goals**
  - A rollback that bypasses any check a normal edit runs: version, row scope, field rights, references, retired read-only.
  - A partial rollback that silently skips fields.
  - A rollback that reveals hidden old values.

## Approaches (picked: 1)
1. **Replay as an edit through the existing write path** (`applyUpdate`/`editMember` on direct entities; `submitChangeRequest` with kind `update` on approval entities), with channel `rollback`. One security path, small. **Picked.**
2. A separate restore routine that copies a history snapshot into the row. It would duplicate validation and rights checks, which is the anti-goal.
3. Rollback as a new change request kind `rollback`. That adds a kind for no behaviour difference: an approved rollback is an update.

## Design
- **Function `rollbackMember`:** `{ modelCode, entityCode, code, toVersion, expectedVersion }` → `Result<RollbackResult>`.
  - `RollbackResult` is `{ applied: MemberRow } | { request: ChangeRequestSummary }`.
  - Read access is needed to find the history row. The member must be in the caller's scope. A missing member, an out-of-scope member, or a version that doesn't exist all give the same answer: an existence oracle must not appear.
  - **What is restored:** the snapshot's `name` and its attribute values for attributes that still exist. Attributes added since keep their current value. Only fields whose snapshot value differs from the current value are sent as the edit's `given` fields, so unchanged hidden fields don't trip the field rules.
  - **Refusals:**
    - Nothing differs → `invalid` "Nothing to change".
    - A differing field the caller can't write → the normal `forbiddenField` errors. The whole rollback is refused, never applied in part.
    - The member is retired → the normal "Retired members are read-only".
    - A reference value whose target is now retired or missing → the normal `reference` error.
    - `expectedVersion` is out of date → the normal `conflict`.
  - **Direct entities:** the same write as `updateMember`, with history channel `rollback`. Needs `write` scope.
  - **Approval entities:** submits an update change request, exactly as `submitChangeRequest` would, with request channel `rollback`. Needs `submit` scope. Approving it writes history with channel `rollback`.
- **Data (migration 4):**
  - `mdm.MemberHistory.restoredFrom int NULL`.
  - `mdm.ChangeRequest.restoredFrom int NULL`.
  - Allow `'rollback'` in `ChangeRequest.channel`.
  - `HistoryEntry` and `ChangeRequestSummary` expose `restoredFrom`.
- **UI (member history):**
  - Every history entry except the current version gets "Restore this version", when the caller can write (direct) or submit (approval) and the member isn't retired.
  - Clicking it shows, in place, the fields that would change (current → restored) and asks for confirmation (house `InlineConfirm`). Masked fields aren't listed.
  - On success: a direct entity reloads the member and history; an approval entity shows the "Submitted for approval" state from 3b.
  - History entries with `restoredFrom` read "Rolled back to version N".
  - The request detail shows "Rollback to version N" in its header.
- **README:**
  - Rewrite `README.md` in the Powertools style:
    - centered banner, badges, a one-line pitch and quick links;
    - "Who it is for", a "Words used" glossary (model, entity, attribute, member, steward, change request), and the current status;
    - "Quick start" (from `docs/dev-setup.md`) and "What's inside" (designer, members and grid, approval, history and rollback, security);
    - "Security model", "Troubleshooting", "Known limits", "For developers" (commands, tests, repo layout, docs links) and the roadmap.
  - Banner as SVG in `docs/images/`. Screenshots of the local app taken with the browser tools, using sample data only.
  - Update the `PRODUCT.md` status line.

## Constraints
- LF line endings; UI from `@/ui` following `DESIGN.md`; changed states not colour-only.
- Screenshots must not contain real client data, tokens or email addresses other than `@example.com` sample users.

## Left to the builder
- Whether `rollbackMember` lives in `member-functions.ts` or `change-request-functions.ts`.
- How the CHECK constraint is replaced in migration 4.
- The exact README wording and section order.
- Which screens to screenshot.
- Test layout.
