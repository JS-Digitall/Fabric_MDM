# Phase 4a: Import and Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stewards import members from Excel or CSV through a map → preview → import wizard. Every row goes through the normal save or approval path, and failed rows are skipped and downloadable. Anyone who can read an entity exports the filtered members to CSV or Excel in a shape that imports back unchanged.

**Architecture:**
- **Browser side:** the browser parses the file (`read-excel-file`, `papaparse`) and maps columns.
- **Server side:** two new Functions, `previewImport` (dry run) and `importMembers` (commit). They take up to 500 rows per call and reuse the existing check and write steps in `member-core.ts` and `change-request-functions.ts`. Each row runs in its own transaction.
- **Migration 5** allows channel `import` on change requests.
- **Export** pages through `queryMembers` in the browser and writes the file with `papaparse` or `write-excel-file`.

**Tech Stack:** TypeScript, Rayfin Functions (`udf.func`), mssql / SQL Server, React 19, Vitest + Testing Library + vitest-axe, read-excel-file, write-excel-file, papaparse (all MIT).

**Spec:** `docs/superpowers/specs/2026-12-07-phase4a-import-export-design.md`

## Global Constraints

- **Chunks:** at most 500 rows per `previewImport` or `importMembers` call. A malformed row (not an object, or `code` not a string) fails the whole call before anything runs, with `At most 500 rows per call` or `Every row needs a code`.
- **File caps:** at most 10,000 data rows on direct entities, and 500 on approval entities. Copy:
  - `This file has {n} rows; import at most 10,000 at a time`
  - `Split the file: at most 500 rows on entities that need approval`
- **Access:**
  - direct entities need `write`, and approval entities need `submit`; otherwise the whole call is refused;
  - missing and out-of-scope update targets get `You cannot change this member`;
  - unexpected row errors get `Could not be checked, try again` (preview) or `Could not be saved, try again` (import), and are logged with `console.error`. The batch goes on.
- **Cell rules:**
  - a blank cell means "not given";
  - an unmapped column is untouched;
  - status is never a target;
  - clearing by import is impossible.
- **Equal-value drop (updates):** a given field whose value, normalised through `coerce`, equals the stored value is removed before the checks. Fields the caller can't read (`masked` for them) are **never** dropped. If nothing is left, the action is `unchanged`.
- **File version:** an update row with `version` different from the stored version → `fe(null, 'conflict', 'Changed since your export (version {file}, now {stored})')`. A create row ignores `version`.
- **Pending:** on approval entities, the preview reports an open request on the member as `fe(null, 'pending', 'A change is already pending for this member')`, and an open create of the same code as `fe('code', 'duplicate', 'A member with this code is already requested')`.
- **Channels:** history channel `import` on direct entities; request channel `import` on approval entities. Callers can't pick `import` through any other Function (`channelOf` stays unchanged).
- **Batch:** one `batchId` per import run. The first `importMembers` call creates it, and later calls pass it back. A passed `batchId` is accepted only if every request with that id is the caller's and in this entity; otherwise the whole call fails with `fe('batchId', 'invalid', 'Unknown batch')`.
- **Export:**
  - columns `Code, Name, Status, Version`, then every readable attribute by name, in display order;
  - CSV in UTF-8 with BOM and comma delimiter;
  - dates as `yyyy-mm-dd`, or a full ISO string when there's a time;
  - decimals with a dot;
  - reference attributes as the target code;
  - file name `<model>_<entity>_<yyyy-mm-dd>.csv|xlsx`.
- **Contract:** `previewImport` and `importMembers` go into `MdmFunctionsSchema` and `MDM_FUNCTION_NAMES` (`app/packages/tests/src/contract.test.ts`). Rebuild with `npm run -w rayfin-functions build`.
- **Code style:**
  - LF line endings;
  - UI only from `@/ui`, following `DESIGN.md`;
  - states are not shown by colour alone;
  - the only new dependencies are the three libraries, in `frontend` only.
- **Integration tests:** `npm run test:int` wipes the local dev DB; the controller restores the developer's admin role afterwards.

## Review Focus

- **A German Excel CSV:** `;`-delimited, Windows-1252 or UTF-8 with BOM, a header with umlauts (`Straße`). It should parse, and the header should auto-map. → Task 3 test (`;` + BOM + umlaut header). Windows-1252 isn't covered: papaparse reads the file as UTF-8, so a 1252 file shows replacement characters. Task 3 shows a notice when the text contains `�`: `Save the file as CSV UTF-8 and try again`.
- **Excel cells that look like numbers but map to a text attribute**, such as a postal code `01067` that Excel stored as `1067`. The value is sent as the cell's text. A leading zero lost in Excel is the file's problem; we don't invent it. → Task 3 test (a number cell mapped to text is sent as the string `"1067"`).
- **An exported file re-imported untouched:** every row is `unchanged`, including dates with a time, decimals like `12.50`, references, and hidden columns that aren't exported. → Task 1 test (round-trip values) + Task 4 test (export rows feed `toImportRows` unchanged).
- **The same code twice in the file:** both rows error, neither is sent, and both appear in the failed-rows CSV. → Task 3 test.
- **A preview over a slow connection, then cancel:** no later chunk is sent, and the done step reports what was sent. → Task 5 test.

---

### Task 1: Migration 5, shared types, `previewImport`

**Files:**
- Modify: `app/packages/functions/src/migrations/index.ts`. Add version 5, which drops `CK_ChangeRequest_channel` and re-adds it with `('ui','grid','import','api','rollback')`.
- Modify: `app/packages/shared/src/mdm.ts`. Add the types under Interfaces, plus the schema entries `previewImport` and `importMembers`. `ChangeRequestSummary['channel']` gains `'import'`.
- Modify: `app/packages/functions/src/mdm/member-core.ts`: `Channel` gains `'import'`.
- Create: `app/packages/functions/src/mdm/import-functions.ts` (registers both Functions; import it wherever the other `*-functions.ts` are imported in `function_app.ts`).
- Modify: `app/packages/functions/src/mdm/change-request-functions.ts`. Export `propose` and `submitOne` (no behaviour change).
- Modify: `app/packages/tests/src/contract.test.ts`.
- Test: create `app/packages/tests/src/import.int.test.ts`, with the setup copied from `rollback.int.test.ts`:
  - Customer, direct, scoped by region, with `taxId` sensitive and a `stewardNoTax` who can't see it;
  - an attribute `since` (date) and an attribute `limit` (decimal);
  - Supplier on approval, with `requestor.emea` and `approver.emea`.

**Interfaces:**
- Produces (shared):
  - `ImportRow = { code: string; name?: string; version?: number; values: Record<string, MemberValue> }`
  - `ImportChange = { field: string; from: MemberValue; to: MemberValue }`. `field` is `'name'` or an attribute code.
  - `ImportPreviewRow = { code: string; action: 'create' | 'update' | 'unchanged'; baseVersion: number | null; changes: ImportChange[] } | { code: string; action: 'error'; errors: FieldError[] }`
  - `ImportCommitRow = ImportRow & { expectedVersion: number | null }`
  - `ImportResultRow = { code: string; ok: true; action: 'created' | 'updated' | 'requested' } | { code: string; ok: false; errors: FieldError[] }`
  - `ImportResult = { batchId: string | null; rows: ImportResultRow[] }`
  - schema: `previewImport: { input: { input: EntityRef & { rows: ImportRow[] } }; output: Result<ImportPreviewRow[]> }`, `importMembers: { input: { input: EntityRef & { rows: ImportCommitRow[]; batchId?: string } }; output: Result<ImportResult> }`
- Produces (functions, `import-functions.ts`, used by Task 2):
  - `importContext(ctx, model, entity): Promise<Ctx | Result<never>>`: `write` for direct, `submit` for approval.
  - `dropEqual(meta, policy, stored: MemberRow, row: ImportRow): { name?: string; values: Record<string, unknown> }`. Compare `coerce(field, given)` against the stored canonical value from `toMember`. Masked fields are kept.
  - `pendingErrors(tx, meta, code, kind): Promise<FieldError[]>` reads open `mdm.ChangeRequest` rows (the same predicate as `UX_ChangeRequest_open`).
  - `checkRow(tx, c, row): Promise<ImportPreviewRow>` is shared by the preview and by Task 2's commit.
- Consumes: `context`, `inTx`, `readRow`, `toMember`, `maskMember`, `checkCreate`, `checkUpdate`, `editMember`, `Refusal`, `fe`, `ok`, `fail` (member-core); `propose` (change-request-functions); `coerce` (validate).

**Algorithm (decided):** for each row, open a transaction that is **always rolled back**. Use `inTx`-like handling but rollback on success, so put it in a small `dryRun(db, fn)` helper in `import-functions.ts`.
1. Look up the stored row with `readRow` within `c.scope`.
2. **If found (update):**
   - check `row.version` (if present) against the stored version first;
   - then run `dropEqual`; nothing left → `unchanged`;
   - otherwise run `checkUpdate(..., editMember(given))` (direct) or `propose(tx, c, 'update', ...)` plus `pendingErrors` (approval).
   - `changes` lists each remaining given field as `from` (stored value masked by `maskMember`; a masked field's `from` is `null`) → `to` (the coerced value).
3. **If not found (create):**
   - run `checkCreate(tx, c, row, true)` (direct), or `propose(tx, c, 'create', ...)` plus `pendingErrors` (approval);
   - `changes` lists every given field with `from: null`;
   - `baseVersion: null`.
4. A `Refusal` becomes `{ action: 'error', errors }`. A `Forbidden:` error becomes `You cannot change this member`.

- [ ] **Step 1: Write failing tests** in `import.int.test.ts`:
  - **Mixed batch:** `steward.emea` previews `[E1 city changed, NEW1 with required fields, E2 same values as stored, BAD with limit 'abc']`. Actions are `['update', 'create', 'unchanged', 'error']`. E1 has `changes: [{ field: 'city', from: 'Bonn', to: 'Köln' }]` and `baseVersion` equal to E1's version. BAD's errors are `['limit:invalid']`.
  - **Round trip:** E3 has `since = '2026-03-01T10:30:00.000Z'` and `limit = '12.5'`. A row with exactly `toMember`'s values (`since` full ISO, `limit` `'12.50'`, region as a code) → `unchanged`.
  - **Hidden field:** `stewardNoTax` sends `taxId` equal to the stored value. The row is `error` with `['taxId:forbiddenField']`, and nothing in the response contains the stored taxId.
  - **Masked `from`:** `steward.emea` (can read taxId) gets `from` = stored. A role with `read` but not `write` on a field gets `forbiddenField`, not a leaked `from`. Assert `JSON.stringify(result)` doesn't contain the hidden value.
  - **Out of scope:** an APAC code that exists → `['code:duplicate']` with `A member with this code already exists`, the same as `createMember` for that caller.
  - **File version:** a row with `version: 1` when E1 is at version 2 → `['null:conflict']`, with the message `Changed since your export (version 1, now 2)`.
  - **Approval:**
    - after `submitChangeRequest` on S1, preview S1 → `['null:pending']`;
    - after a pending create of `S9`, preview S9 → `['code:duplicate']`, with `already requested`.
  - **Nothing written:** after any preview, `getMember` versions and the request count are unchanged.
  - **Caps:** 501 rows → `['rows:invalid']`; `reader` → refused.
  - Add `previewImport` and `importMembers` to `MDM_FUNCTION_NAMES`. `contract.test.ts` stays red until Task 2.
- [ ] **Step 2: Run** `npm run test:int -- import` (from `app/`). Expected: FAIL (`previewImport` is not a function).
- [ ] **Step 3: Implement** migration 5, the shared types, the `Channel` change, the exports, and `import-functions.ts` with `previewImport`. Register `importMembers` as a stub returning `fail([fe(null,'invalid','Not implemented')])`, so the contract compiles.
- [ ] **Step 4: Run** `npm run -w rayfin-functions build && npm run test:int -- import migrate && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(4a): previewImport dry-runs import rows through the normal checks`.

---

### Task 2: `importMembers`

**Files:**
- Modify: `app/packages/functions/src/mdm/import-functions.ts`.
- Test: extend `app/packages/tests/src/import.int.test.ts`.

**Interfaces:**
- Consumes: Task 1's `importContext`, `dropEqual`, `pendingErrors`; and `checkCreate`, `insertMember`, `checkUpdate`, `writeUpdate`, `submitOne`.
- Produces: `importMembers` per the shared schema.

**Algorithm (decided):**
1. Validate the rows and the cap as in the preview.
2. **Approval entities, batch id:**
   - if `batchId` is given, check that it's a GUID and run `SELECT COUNT(*) FROM mdm.ChangeRequest WHERE batchId=@b AND (requestedBy<>@me OR modelCode<>@m OR entityCode<>@e)`. If the count is `> 0`, or no row with that id exists, fail with `fe('batchId','invalid','Unknown batch')`.
   - otherwise use `randomUUID()`.
3. **Per row (its own transaction via `inTx`, or `submitOne` for approval):**
   - **Direct update:** `row.expectedVersion` → `checkUpdate` (conflict as usual), then `dropEqual`. If nothing is left → ok `updated`, with no write. Then `writeUpdate(..., 'import', null)`.
   - **Direct create** (`expectedVersion === null`): `checkCreate`, then `insertMember(..., 'import', null)`.
   - **Approval:** `submitOne(c, kind, code, expectedVersion, given, 'import', batchId)` → ok `requested`.
   - **File version check:** same as the preview, before the write.
4. Error mapping is copied from `updateMembers` (`Forbidden:` → `You cannot change this member`; else log + `Could not be saved, try again`).
5. Return `{ batchId: approval ? batchId : null, rows }`.

- [ ] **Step 1: Write failing tests:**
  - **Direct mixed:** an update, a create and an error. The update and create land; history has `channel: 'import'`; the bad row is reported and the others still commit.
  - **Edit after preview:** E1 is edited after the preview, then imported with the preview's `baseVersion` → `['null:conflict']`, and E1 keeps the other edit.
  - **Create raced:** a create row whose code was created after the preview → `['code:duplicate']`.
  - **Unchanged:** an `unchanged` row sent anyway → ok, with E2's version unchanged.
  - **Approval:**
    - two calls of 2 rows each, the second passing the first's `batchId`: 4 pending requests, all with that `batchId` and `channel: 'import'`, and members unchanged;
    - `approver.emea` approves one, and history has `channel: 'import'`.
  - **Foreign batch:** `requestor.emea` passes a `batchId` that belongs to another user's grid submit → `['batchId:invalid']`, and nothing is inserted.
  - **Migration:** a request with `channel 'import'` inserts (migration 5 works).
- [ ] **Step 2: Run** `npm run test:int -- import`. Expected: FAIL.
- [ ] **Step 3: Implement** `importMembers`.
- [ ] **Step 4: Run** `npm run -w rayfin-functions build && npm run test:int && npm run typecheck`. Expected: all PASS, including `contract`, `change-requests` and `rollback`.
- [ ] **Step 5: Commit** `feat(4a): importMembers commits import rows directly or as one request batch`.

---

### Task 3: File parsing, mapping, row building (frontend helpers)

**Files:**
- Modify: `app/packages/frontend/package.json`. Add `read-excel-file`, `write-excel-file` and `papaparse` (+ `@types/papaparse` as a dev dependency). Run `npm install` from `app/`.
- Create: `app/packages/frontend/src/mdm/import/parse.ts` and `parse.spec.ts`.
- Create: `app/packages/frontend/src/mdm/import/mapping.ts` and `mapping.spec.ts`.

**Interfaces (produce, used by Tasks 4–5):**
- `type Cell = string | number | boolean | Date | null`
- `type Sheet = { headers: string[]; rows: Cell[][]; warning: string | null }`
- `parseFile(file: File): Promise<Sheet>`:
  - `.csv` goes through `Papa.parse` with `skipEmptyLines: 'greedy'` and delimiter auto-detection; the BOM is stripped;
  - `.xlsx` goes through `readXlsxFile(file)` (first sheet);
  - anything else throws `Use an .xlsx or .csv file`;
  - `warning` is `Save the file as CSV UTF-8 and try again` when any cell contains `�`.
- `type Target = { kind: 'ignore' } | { kind: 'code' } | { kind: 'name' } | { kind: 'version' } | { kind: 'attr'; code: string }`
- `autoMap(headers: string[], entity: EntityDto): Target[]`:
  - case-insensitive, trimmed match on `Code`, `Name`, `Version`, or a writable attribute's (`access === 'write'`) code or name;
  - `Status` → ignore;
  - a header matching more than one target, or a target already taken by an earlier column → ignore.
- `mappingErrors(targets: Target[]): string[]`: `Map one column to Code`, and `{target} is mapped twice`.
- `toImportRows(sheet: Sheet, targets: Target[], entity: EntityDto): { rows: { line: number; row: ImportRow }[]; errors: { line: number; code: string; errors: FieldError[] }[] }`. Rules:
  - cells are trimmed;
  - a blank cell or `null` means not given;
  - a `Date` becomes `yyyy-mm-dd` when it's midnight UTC, or the ISO string otherwise;
  - a number mapped to a text or reference attribute becomes `String(n)`;
  - a number or boolean mapped to other types passes through;
  - other values become strings;
  - a Version cell that isn't a whole number → error `fe('version','invalid','Version must be a whole number')`;
  - a code that appears more than once → error on each of its lines `fe('code','duplicate','Appears more than once in the file')`;
  - a row with a blank code → error `fe('code','required','Code is empty')`;
  - `line` is the 1-based spreadsheet line (header = 1).
- `failedRowsCsv(sheet: Sheet, failures: Map<number, string>): string` uses `Papa.unparse` and the BOM. It writes the original headers plus `Error`, with only the failed lines, and joins messages with `; `.

- [ ] **Step 1: Write failing tests:**
  - **`parse.spec`:**
    - a `;`-delimited CSV with BOM and header `Straße` → `headers[0] === 'Straße'`;
    - a quoted comma inside a field stays one cell;
    - empty lines are dropped;
    - a file with `�` sets `warning`;
    - an `.xlsx` built with `write-excel-file` in the test parses back headers, a number and a `Date`;
    - a `.txt` file rejects.
  - **`mapping.spec`:**
    - `autoMap(['code','NAME','City','Status','Version','Unknown'])` → `code, name, attr city, ignore, version, ignore`;
    - a read-only attribute header → ignore;
    - an ambiguous header → ignore;
    - `mappingErrors` with no code, and with two columns on `city`;
    - `toImportRows`: a blank cell is omitted from `values`; a `Date(2026-03-01T00:00Z)` → `'2026-03-01'`; `Date(2026-03-01T10:30Z)` → the ISO string; `1067` on a text attribute → `'1067'`; Version `'2.5'` → error; a duplicate code on lines 3 and 5 → two errors and no rows for that code;
    - `failedRowsCsv` writes the headers + `Error` and only the failed lines.
- [ ] **Step 2: Run** `npm test -- import/` (from `app/`). Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- import/ && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(4a): parse, map and build import rows from CSV and Excel`.

---

### Task 4: Export

**Files:**
- Create: `app/packages/frontend/src/mdm/import/export.ts` and `export.spec.ts`.
- Create: `app/packages/frontend/src/mdm/import/ExportButton.tsx` and `ExportButton.spec.tsx`.
- Modify: `app/packages/frontend/src/mdm/MemberList.tsx`. Show `ExportButton` in the toolbar row (left of the dirty-state actions), passing the same `filters`, `orderBy` and `search` that `request()` builds. Pull that object into a `currentQuery()` so both use it. The button is disabled while `dirty`.

**Interfaces:**
- Consumes: `mdm('queryMembers', …)`, `EntityDto`, `MemberRow`; `failedRowsCsv`'s BOM + `Papa.unparse` pattern (Task 3).
- Produces:
  - `exportColumns(entity: EntityDto): { header: string; get: (m: MemberRow) => MemberValue }[]`: Code, Name, Status, Version, then attributes with `access !== 'none'` in `displayOrder`, by name;
  - `fetchAll(query: Omit<MemberQuery,'pageSize'|'after'>, onProgress: (n: number) => void, signal: AbortSignal): Promise<MemberRow[]>`, with `pageSize: 500`, following `nextCursor`;
  - `toCsv(entity, rows): Blob` and `toXlsx(entity, rows): Promise<Blob>`, where date strings become `Date` cells, decimals and ints become numbers, and booleans become booleans;
  - `exportFileName(model, entity, ext, today = new Date())`.
- **Button behaviour:** a house popover menu with "CSV" and "Excel". While running, it shows `Exporting {n} members…` with a Cancel button. It downloads through an object URL and an `<a download>`. Errors go into a `role="alert"` line.

- [ ] **Step 1: Write failing tests:**
  - **`export.spec`:**
    - `exportColumns` leaves out the attribute with `access: 'none'` and keeps the order;
    - `toCsv` text starts with `﻿`, its header line is `Code,Name,Status,Version,City,…`, and a value with a comma is quoted;
    - **round trip:** `toImportRows(parsed toCsv output, autoMap(...))` yields `values` equal to each member's readable values, and `version` equal to `member.version`;
    - `exportFileName('crm','Customer','csv', new Date('2026-12-08'))` === `crm_Customer_2026-12-08.csv`.
  - **`ExportButton.spec`:**
    - with mocked `mdm` returning two pages, `queryMembers` is called twice with `pageSize: 500` and the second call's `after`, and `URL.createObjectURL` is called once;
    - cancel stops after the current page;
    - `axe` reports no violations.
- [ ] **Step 2: Run** `npm test -- export ExportButton`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: PASS (the `MemberList.spec` tests are unchanged).
- [ ] **Step 5: Commit** `feat(4a): export filtered members to CSV or Excel`.

---

### Task 5: Import wizard

**Files:**
- Create: `app/packages/frontend/src/mdm/import/ImportWizard.tsx` and `ImportWizard.spec.tsx`.
- Modify: `app/packages/frontend/src/mdm/MemberList.tsx`. Add an "Import" toolbar button, shown when `entity.editMode === 'approval' ? entity.canSubmit : entity.canWrite` and disabled while `dirty`. It opens the wizard. On close after any rows were imported, reload the page (existing `request()` path).

**Interfaces:**
- Consumes: Task 3 (`parseFile`, `autoMap`, `mappingErrors`, `toImportRows`, `failedRowsCsv`); `previewImport`, `importMembers` (Tasks 1–2); `Dialog`, `Button`, `StageStrip`, `Notice` and `DataTable` from `@/ui`.
- **The steps:** a house `Dialog`, wide, with a `StageStrip` labelled `File · Map columns · Preview · Done`.
  1. **File:**
     - a file input (`accept=".xlsx,.csv"`), plus drop onto the dialog;
     - shows `parseFile` errors, the `warning` notice, and the row-cap copy (from Global Constraints) based on `entity.editMode`.
  2. **Map columns:**
     - one row per header: header, first non-blank sample, and a `<select aria-label="Map column {header}">`;
     - `mappingErrors` shown above the table; Next is disabled while there are any.
  3. **Preview:**
     - `toImportRows` client errors are merged with `previewImport` results, called in chunks of 500 sequentially, with `Checking {n} of {total}…`;
     - counts line: `{create} create · {update} update · {unchanged} no change · {errors} errors`;
     - a table of line, code, action, and changes (`{Field name}: {from ?? '–'} → {to}`) or error messages;
     - a "Show errors only" checkbox;
     - the primary button is `Import {create+update} rows` (`Submit {n} for approval` on approval entities), disabled at 0.
  4. **Import:**
     - only `create`/`update` rows are sent, with `expectedVersion = baseVersion`, in chunks of 500;
     - `batchId` is threaded from the first result;
     - shows `Importing {n} of {total}…` with a Cancel button that stops after the current chunk.
  5. **Done:**
     - shows `{created} created · {updated} updated · {requested} submitted for approval · {failed} failed`;
     - after a cancel, it adds `Stopped after {sent} of {total} rows; the rest were not imported`;
     - a "Download failed rows" button (when failed > 0) gives the `failedRowsCsv` of the client errors + preview errors + commit failures, named `<model>_<entity>_failed.csv`;
     - on approval entities, a link `Open the inbox`, using the existing route to the requests view.

- [ ] **Step 1: Write failing tests** with mocked `mdm` and an in-memory CSV `File`:
  - **Happy path:** upload → auto-mapped → Next → preview counts `1 create · 1 update · 1 no change · 1 errors` → `Import 2 rows` → `importMembers` called once with exactly the two rows and their `expectedVersion` → done counts → the failed-rows download contains the error line.
  - **Approval:** a 501-row file shows the 500-row copy and has no Next; with 3 rows, the button reads `Submit 2 for approval`, and the second chunk passes the first `batchId` (use 600 rows on a direct entity to check chunking: two `previewImport` calls of 500 and 100).
  - **Cancel during import:** cancel while the first `importMembers` promise is pending → no second call, and the done step shows the `Stopped after` copy.
  - **Mapping errors:** set Code to Ignore → `Map one column to Code` is shown and Next is disabled.
  - The Import button is hidden for a read-only entity.
  - `axe` reports no violations on each step.
- [ ] **Step 2: Run** `npm test -- ImportWizard MemberList`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(4a): import wizard with mapping, preview and failed-rows download`.

---

### Task 6: Docs and product status

**Files:**
- Modify: `PRODUCT.md` (status: 4a shipped; next 4b duplicate rules).
- Modify: `README.md`:
  - remove `No import or export yet (phase 4)` from Known limits;
  - add an "Import and export" section to "What's inside" (3–5 bullets: mapping, preview, skip-and-download failed rows, approval batch and 500-row cap, Version column guarding against edits since export, CSV UTF-8 tip);
  - update the status badge and roadmap row.

- [ ] **Step 1:** Edit both files. Check that every relative link resolves.
- [ ] **Step 2: Run** from `app/`: `npm run typecheck && npm run lint && npm test`. Expected: PASS.
- [ ] **Step 3: Commit** `docs(4a): import and export in README and product status`.
