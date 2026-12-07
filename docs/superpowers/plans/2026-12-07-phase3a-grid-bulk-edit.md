# Phase 3a: Grid Bulk Edit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stewards edit many members in the member grid, paste TSV blocks from Excel, and save all changed rows in one call with per-row success or errors.

**Architecture:** A new `updateMembers` Function runs the existing single-member update path once per row, each in its own transaction, so security, version checks and history stay in one place. The grid uses AG Grid Community's built-in cell editing; edit state, paste and save results live in `MemberList`, with pure helpers in `grid-edit.ts`. `EntityWorkspace` extends its existing navigation guard to cover unsaved grid edits.

**Tech Stack:** TypeScript, Rayfin Functions (`udf.func`), mssql, React 19, AG Grid Community, Vitest + Testing Library + vitest-axe.

**Spec:** `docs/superpowers/specs/2026-12-07-phase3a-grid-bulk-edit-design.md`

## Global Constraints

- At most **500 rows** per `updateMembers` call; the client splits larger saves into sequential calls.
- History channel for grid saves is **`grid`**.
- Approval entities (`editMode = 'approval'`): `updateMembers` returns `{ ok: false, errors: [notSupported] }` for the whole call; the grid offers no editing there.
- Editable cells: attributes with `access === 'write'`, plus `name`. Never `code`, `status`, masked cells, or rows with `status === 'retired'`. Only when `entity.canWrite`.
- No new dependency. No AG Grid Enterprise features.
- Changed and error states are not colour-only: text or icon plus `aria-invalid` where applicable; every error reachable by keyboard.
- Copy: conflict message is exactly `Someone else changed this member`; skipped paste lines: `{n} lines skipped: not loaded`.

## Review Focus

- **Paste of Excel cells containing tabs, newlines or quotes** (`"a""b"`, multi-line cells, trailing CRLF): one cell per Excel cell, no empty trailing row. → Task 2 tests.
- **Row the caller can read but not write in its row scope** (e.g. steward EMEA editing a row moved to APAC by someone else): that row returns an error, other rows still save, call does not reject. → Task 1 test.
- **Detail pane saves a member that also has grid edits**: the grid keeps the edits, and the next Save all returns the conflict for that row instead of silently overwriting. → Task 3 test.
- **Editing a cell back to its original value**: the row stops counting as changed and is not sent. → Task 3 test.
- **Paste starting in a read-only column or over masked/retired cells**: those cells are skipped, the rest of the block lands in its columns. → Task 3 test.

---

### Task 1: `updateMembers` Function

**Files:**
- Modify: `app/packages/shared/src/mdm.ts` (schema entry + `BatchRowResult` type)
- Modify: `app/packages/functions/src/mdm/member-functions.ts:35` (`channelOf`), `:156-203` (`applyUpdate` split), new `udf.func('updateMembers', …)`
- Modify: `app/packages/tests/src/contract.test.ts:6-8` (add name)
- Test: `app/packages/tests/src/members.int.test.ts` (new `describe('updateMembers')`)
- Regenerated: `app/packages/functions/runtimemetadata.json` (by the functions build)

**Interfaces:**
- Produces (shared):
  ```ts
  export interface BatchRowInput { code: string; expectedVersion: number; name?: string | null; values?: Record<string, MemberValue> }
  export type BatchRowResult = { code: string; ok: true; member: MemberRow } | { code: string; ok: false; errors: FieldError[] };
  updateMembers: { input: { input: EntityRef & { rows: BatchRowInput[] } }; output: Result<BatchRowResult[]> };
  ```
  Results are in input order. Channel is always `grid` (not caller-chosen).
- Produces (functions): `channelOf` maps `'grid' → 'grid'`, `'ui' → 'ui'`, else `'api'`.

- [ ] **Step 1: Write failing int tests** in `members.int.test.ts` (reuse `steward`, `admin`, `key`, `create`, `errorsOf`):
  - `saves good rows and reports bad ones`: create `B1`,`B2` (region EMEA); call with `[{code:'B1',expectedVersion:1,values:{segment:'ENT'}},{code:'B2',expectedVersion:1,values:{revenue:'abc'}}]` → `r.ok === true`, `r.value[0]` `{code:'B1', ok:true, member: {version:2, values:{segment:'ENT'}}}`, `r.value[1]` `{code:'B2', ok:false}` with errors `['revenue:type']`; B2 still version 1.
  - `history records channel grid`: after the above, `getMemberHistory(B1)[0].channel === 'grid'`.
  - `stale version is a row conflict`: `expectedVersion: 1` on B1 (now 2) → row errors `[{field:null, code:'conflict', message:'Someone else changed this member'}]`.
  - `row outside the caller's scope is a row error, not a rejection`: admin moves `B3` to APAC; steward batch `[B3 edit, B1 edit]` → B3 `ok:false` with code `invalid`, B1 `ok:true`. Same error for a code that does not exist (`NOPE`) — identical message (no existence oracle).
  - `more than 500 rows is refused`: 501 rows → `r.ok === false`, errors `[{field:'rows', code:'invalid'}]`.
  - `approval entity refuses the whole call`: set entity `editMode = 'approval'` via `sqlAdmin()` on a separate entity → `errorsOf(r) === ['null:notSupported']`.
  - `reader is rejected`: `reader` call rejects (`await expect(...).rejects.toThrow(/Forbidden/)`), as `updateMember` does today.
- [ ] **Step 2: Run** `npm run test:int -- members` (from `app/`) → new tests FAIL (`updateMembers` undefined).
- [ ] **Step 3: Implement.**
  - Split `applyUpdate` into the context load (`context(ctx, …, 'write')` + `notSupported`) and `updateOne(c: Awaited<ReturnType<typeof context>>, code: string, expectedVersion: number, channel: Channel, given, change): Promise<Result<MemberRow>>` holding the existing transaction body. `applyUpdate` becomes load + `updateOne`; `updateMember`/`setMemberStatus` behaviour unchanged.
  - Extract the `updateMember` change callback into a named function reused by both `updateMember` and `updateMembers`.
  - `updateMembers`: validate `Array.isArray(rows) && rows.length <= 500` (else `fail([fe('rows','invalid','At most 500 rows per save')])`); load context once; loop rows sequentially calling `updateOne(..., 'grid', …)`. Catch an `Error` whose message starts with `Forbidden:` per row → `{ code, ok:false, errors:[fe(null,'invalid','You cannot change this member')] }`; rethrow anything else.
  - Add `'updateMembers'` to `MDM_FUNCTION_NAMES` in `contract.test.ts`.
- [ ] **Step 4: Run** `npm run -w rayfin-functions build && npm run test:int -- members contract` → PASS; `npm run typecheck` → no errors.
- [ ] **Step 5: Commit** `feat(members): updateMembers batch save with per-row results`

---

### Task 2: Grid edit helpers (`grid-edit.ts`)

**Files:**
- Create: `app/packages/frontend/src/mdm/grid-edit.ts`
- Test: `app/packages/frontend/src/mdm/grid-edit.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  /** Excel/TSV clipboard text → rows of cells. Quoted cells may hold tabs, newlines and "" escapes. */
  export function parseTsv(text: string): string[][];
  /** One pasted or typed string → the value sent to the server. Empty/whitespace → null. */
  export function toCellValue(attr: AttributeDto, raw: string): MemberValue;
  /** Edits for one row: only fields whose value differs from `row`. Name uses key 'name'. */
  export type RowEdits = { baseVersion: number; name?: string | null; values: Record<string, MemberValue> }; // baseVersion: row.version at the first edit
  export function withEdit(edits: RowEdits | undefined, row: MemberRow, field: string, value: MemberValue): RowEdits | undefined; // undefined when nothing differs
  export function chunk<T>(items: T[], size: number): T[][];
  ```

- [ ] **Step 1: Write failing tests** in `grid-edit.spec.ts`:
  - `parseTsv('a\tb\r\nc\td\r\n')` → `[['a','b'],['c','d']]` (no empty trailing row).
  - `parseTsv('"x\ty"\t"line1\nline2"\t"say ""hi"""')` → `[['x\ty','line1\nline2','say "hi"']]`.
  - `parseTsv('one')` → `[['one']]`; `parseTsv('a\t\tc')` → `[['a','','c']]`.
  - `toCellValue(text, '  ')` → `null`; `toCellValue(text, ' Acme ')` → `' Acme '` (text kept verbatim); `toCellValue(decimal, ' 12.50 ')` → `'12.50'` (string, trimmed); `toCellValue(int,'7')` → `'7'`.
  - `toCellValue(bool, x)`: `'Yes'|'yes'|'TRUE'|'1'` → `true`; `'No'|'false'|'0'` → `false`; `'maybe'` → `'maybe'` (left for the server to report `type`).
  - `toCellValue(date, '2026-12-07')` → `'2026-12-07'`.
  - `withEdit(undefined, row, 'segment', row.values.segment)` → `undefined`; setting then reverting a field returns `undefined`; `withEdit(undefined, row /* version 3 */, 'name', 'New')` → `{ baseVersion: 3, name: 'New', values: {} }`; a later edit keeps `baseVersion` even if `row.version` moved on.
  - `chunk([1,2,3,4,5], 2)` → `[[1,2],[3,4],[5]]`.
- [ ] **Step 2: Run** `npm test -- grid-edit` (from `app/`) → FAIL (module missing).
- [ ] **Step 3: Implement** the four functions. `parseTsv` is a small state machine (in-quotes flag, `""` → `"`, a quote only opens a quoted cell at cell start); strip one trailing line break before splitting. Values compared with `JSON.stringify(a ?? null)` as in `form.ts` `writableValues`.
- [ ] **Step 4: Run** `npm test -- grid-edit` → PASS.
- [ ] **Step 5: Commit** `feat(ui): grid edit helpers (TSV parse, cell values, row edits)`

---

### Task 3: Editable member grid with Save all, errors and paste

**Files:**
- Modify: `app/packages/frontend/src/mdm/MemberList.tsx`
- Modify: `app/packages/frontend/src/ui/grid-theme.ts` (or the grid CSS it uses) for `.is-changed` / `.is-error` cell classes
- Test: `app/packages/frontend/src/mdm/MemberList.spec.tsx`

**Interfaces:**
- Consumes: `updateMembers` (Task 1), `parseTsv`, `toCellValue`, `withEdit`, `chunk`, `RowEdits` (Task 2).
- Produces: new optional prop `onDirtyChange?: (dirty: boolean) => void` on `MemberList` (called with `true` while any row has edits, `false` after save/discard/unmount), used by Task 4.

Behaviour:
- State `edits: Record<code, RowEdits>` and `rowErrors: Record<code, FieldError[]>`.
- Column `editable` callback: `entity.canWrite && entity.editMode === 'direct' && row.status !== 'retired' && !row.masked.includes(col) && (col === 'name' || attr.access === 'write')`. `valueSetter` routes through `withEdit` and `toCellValue`, never mutates `rowData`; the cell shows the edited value via `valueGetter` reading `edits` first.
- `cellClassRules`: `is-changed` when the field is in the row's edits; `is-error` when `rowErrors[code]` has that field. Error cells set `aria-invalid` via `cellRendererParams`/a small renderer that also shows a warning icon (lucide `CircleAlert`, `aria-hidden`), so the state is not colour-only.
- Opening a member: Enter and double-click open only on non-editable cells (code, status, read-only); on editable cells they start editing (AG Grid default). The code link always opens.
- Bar shown while `Object.keys(edits).length > 0`: `{n} rows changed` (role="status"), **Save all** (primary, `busy` while saving), **Discard** (ghost). Search box, status select and column sorting are **disabled while edits exist**, with the search placeholder `Save or discard changes first`. Load more stays enabled (edits are keyed by code and survive appended rows).
- Save all: build `BatchRowInput` per edited row with `expectedVersion: edits.baseVersion`; send in `chunk(rows, 500)` sequentially. `ok` rows replace their row in `page.rows` and drop their edits/errors; failed rows keep edits and set `rowErrors`. A whole-call `ok:false` (e.g. `notSupported`) or a rejection shows one alert and keeps all edits.
- Error list under the grid (`role="alert"`, only when errors exist): one line per error, `{code} · {field name or "Row"}: {message}`, each with a **Go to cell** button (`api.ensureNodeVisible` + `api.setFocusedCell`). Rows with a `conflict` error also get **Reload row** → `getMember` and replace the row, drop its edits and errors.
- Paste: `onCellKeyDown` ignored for paste; listen to `paste` on the grid container. When a cell is focused and not editing: `parseTsv(clipboardText)`, write the block from the focused row index down and from the focused column right over **displayed** columns, skipping non-editable cells (they consume their column position). Rows beyond the loaded rows are dropped and announced in the status line: `{n} lines skipped: not loaded`.

- [ ] **Step 1: Write failing tests** in `MemberList.spec.tsx` (extend `catalogFixture`/`memberFixture` as needed; mock `updateMembers` via `mdmMock`):
  - `edits a cell and saves all`: edit `segment` of C1 (focus cell, type, Enter) → status shows `1 rows changed`; click **Save all** → `mdm` called with `('updateMembers', {modelCode:'crm', entityCode:'Customer', rows:[{code:'C1', expectedVersion:1, values:{segment:'ENT'}}]})`; on `{ok:true, value:[{code:'C1', ok:true, member:{…version:2}}]}` the bar disappears.
  - `reverting a cell to its original value clears the change`: edit then edit back → no bar, Save all not shown.
  - `failed rows keep edits and list the error`: response with C2 `ok:false, errors:[{field:'revenue', code:'type', message:'Expected a number'}]` → C1 saved, bar shows `1 rows changed`, alert lists `C2 · Revenue: Expected a number`, the cell has `aria-invalid="true"`.
  - `conflict offers Reload row`: C1 conflict → **Reload row** calls `getMember` with `{…, code:'C1'}` and clears the edit.
  - `detail save then grid save conflicts instead of overwriting` (Review Focus): rerender with `updated={{...C1, version:2}}` while C1 has edits → Save all sends `expectedVersion: 1` (the edit's `baseVersion`), so the server reports the conflict.
  - `paste fills a block and skips read-only cells`: focus C1 `name`, paste `"N1\tX\tSMB\r\nN2\tY\tENT\r\nN3\tZ\tSMB"` with only 2 rows loaded and `status` between name and segment in the column order → C1 `{name:'N1', segment:'SMB'}`, C2 `{name:'N2', segment:'ENT'}`, status untouched, status line `1 lines skipped: not loaded`. Also a masked cell in the block is not written.
  - `retired rows and approval entities are not editable`: no edit starts on a retired row; with `editMode:'approval'` no cell is editable.
  - `query controls are disabled while edits exist`: searchbox and status select `toBeDisabled()`.
  - `has no axe violations with an error listed`.
- [ ] **Step 2: Run** `npm test -- MemberList` → new tests FAIL.
- [ ] **Step 3: Implement** the behaviour above in `MemberList.tsx` and the two cell classes (changed: subtle background + left marker; error: destructive border; both theme tokens).
- [ ] **Step 4: Run** `npm test -- MemberList grid-edit` → PASS; `npm run lint && npm run typecheck` → clean.
- [ ] **Step 5: Commit** `feat(ui): edit members in the grid with Save all and paste`

---

### Task 4: Navigation guard for unsaved grid edits

**Files:**
- Modify: `app/packages/frontend/src/mdm/EntityWorkspace.tsx`
- Test: `app/packages/frontend/src/mdm/EntityWorkspace.spec.tsx`

**Interfaces:**
- Consumes: `MemberList` `onDirtyChange` (Task 3); existing `setNavigationGuard`, `parseRoute` (`route.ts`), `Dialog`, `Button` (`@/ui`).

Behaviour: `gridDirty` state from `onDirtyChange`. Guard is set while `dirty || gridDirty`. Guard callback: if the detail is clean, the screen is wide, and the attempted route is a member/newMember of the **same model and entity** (list stays mounted), drop the guard, navigate, and re-arm; otherwise hold it in `pending`. When held because of grid edits (detail clean), show `Dialog` titled `Discard unsaved grid changes?`, body `{n} rows have changes that are not saved.`, buttons **Discard** (clears grid edits via a `discardToken` prop on `MemberList`, then `proceed()`) and **Keep editing** (clears `pending`). Detail-dirty behaviour stays as today. On narrow screens opening a member unmounts the list, so it is held too.

- [ ] **Step 1: Write failing tests**: (a) grid dirty + hashchange to another entity → address restored, dialog shown; **Discard** navigates. (b) wide, grid dirty, open a member of the same entity → navigates without dialog, grid edits kept. (c) narrow, grid dirty, open a member → dialog shown. (d) **Keep editing** closes the dialog and stays.
- [ ] **Step 2: Run** `npm test -- EntityWorkspace` → FAIL.
- [ ] **Step 3: Implement** as described; add `discardToken?: number` prop to `MemberList` (a change clears `edits` and `rowErrors`).
- [ ] **Step 4: Run** `npm test` (whole frontend) → PASS.
- [ ] **Step 5: Commit** `feat(ui): hold navigation while the grid has unsaved edits`

---

### Task 5: End-to-end check and docs

**Files:**
- Modify: `PRODUCT.md` (Phase 3 line: 3a shipped), `docs/superpowers/specs/2026-12-06-phase0-findings.md` item 9 (paste: done in 3a, own TSV parser)

- [ ] **Step 1: Run** from `app/`: `npm run typecheck && npm run lint && npm test && npm run test:int` → all green.
- [ ] **Step 2: Run the app** (`run` skill / `docs/dev-setup.md`) as a steward: edit three cells, paste a 3×3 block copied from Excel (one cell with a newline), Save all with one bad decimal, fix it, save again; open History → channel `grid`. Try leaving the entity with edits → dialog. Screenshot for the PR.
- [ ] **Step 3: Update docs** as listed.
- [ ] **Step 4: Commit** `docs: phase 3a shipped`
