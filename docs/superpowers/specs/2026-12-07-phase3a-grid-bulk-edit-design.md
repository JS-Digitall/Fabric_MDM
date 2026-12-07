# Phase 3a: grid bulk edit (short design)

Phase 3 (Stewardship, B-08 / B-12..14 / B-17) ships in three pieces, in order: **3a grid bulk edit** (this doc), 3b change requests with approval, comments and files, 3c rollback. B-12 "published versions" (releases) moves to phase 5 with publication.

## Intent
Stewards fix and maintain many members at once in the member grid, including pasting a block from Excel (B-08). It is next on the roadmap; no client is waiting on a specific part. 3b will reuse the same batch: in an approval entity, "Save all" becomes "Submit for approval" and the batch becomes one change request.

## Goals, non-goals, anti-goals
- **Goals:** edit cells in the existing grid, see what changed, paste a TSV block, save all changed rows in one call, keep good rows and show errors on bad ones.
- **Non-goals:** creating members from the grid or from a paste (import, phase 4); status changes in the grid (detail form); fill-down, undo, multi-cell range selection; approval entities (still refused with `notSupported` until 3b).
- **Anti-goals:** a second write path whose security checks differ from `updateMember`; losing unsaved edits without a warning.

## Approaches (picked: 1)
1. **AG Grid Community cell editing + own paste handler + batch `updateMembers` Function.** Reuses the grid, theme, keyboard and a11y work; one security path. No dependency. **Picked.**
2. Switch to a grid with native range paste (Glide, RevoGrid): free paste and fill, but redoes theming/a11y and adds a dependency to licence-check.
3. Separate bulk-edit screen: two grids to maintain, context switch for small fixes.

Save behaviour (user's pick): **edit many, then "Save all"; partial success.** Rejected: save per row on leave (no batch for 3b, many calls), all-or-nothing (one bad pasted row blocks everything).

## Design
- **Function `updateMembers`** `{ modelCode, entityCode, channel: 'grid', rows: [{ code, expectedVersion, values?, name? }] }` (max 500 rows) → `{ results: [{ code, ok, member? , errors? }] }`. Each row runs the existing `applyUpdate` path (version check, scope, field rules, reference checks, history with channel `grid`) in its own transaction. Approval entities refuse the whole call with `notSupported`.
- **Editable cells:** attributes the caller can write in that row, plus `name`. `code`, `status`, masked cells and retired rows are read-only. Editors reuse `valueInput` rules (type, length, references by code).
- **Edit state** lives in `MemberList`: a map `code → changed fields`. Changed cells get a "changed" style; a bar shows "N rows changed · Save all · Discard".
- **Paste** (Ctrl+V on a focused cell): parse TSV with quoted cells (`"a\tb"`, `""` escapes, CRLF), write the block from the focused cell right and down over visible columns, skipping read-only cells. Lines past the loaded rows are ignored and reported ("12 lines skipped: not loaded"). Values are parsed client-side the same way the editors parse them; unparseable values become cell errors.
- **Save results:** saved rows replace their row and clear their edits; failed rows keep their edits with the error shown on the cell (or on the row for row-level errors). A version conflict shows "Someone else changed this member" with a "Reload row" action that drops that row's edits.
- **Unsaved edits guard:** changing entity, search, filter, sort or loading more while edits exist asks to discard first (`<dialog>` from the kit).

## Constraints
- Function payload limit 4 MB / 240 s: 500 rows per call; the client splits larger saves.
- Accessibility: changed and error states are not colour-only (icon/text + `aria-invalid`, error text reachable by keyboard).

## Left to the builder
Component split, edit-state shape, exact styling of changed/error cells, test layout.
