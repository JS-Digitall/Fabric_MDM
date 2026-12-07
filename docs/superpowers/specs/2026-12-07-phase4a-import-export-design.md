# Phase 4a: import and export (design)

Phase 4 (Data in/out) ships in three pieces, like phase 3: **4a import and export** (this doc), 4b duplicate rules (B-11), 4c documented API (B-24/25, B-32). Requirements: B-09 (import from Excel and CSV with column mapping, preview and validation) and B-10 (export of filtered members and hierarchies to Excel or CSV).

## Intent
- **Regular steward uploads** (user, 2026-12-07). Stewards keep members up to date from spreadsheets, again and again. This is not a one-off migration, so the priorities are careful matching, a trustworthy preview and the normal approval path. Raw bulk speed comes second.
- **Export** gets members out in the same shape, so a steward can export, edit in Excel and import the file back.

## Goals, non-goals, anti-goals
- **Goals**
  - An import wizard on an entity: file → map columns → preview → import → done.
  - A row whose member code exists is an update. A new code is a create.
  - The preview is as strict as the real save, because the server runs the same checks.
  - Failed rows are skipped, and the steward downloads them with an error column (user, 2026-12-07).
  - On approval entities, every row becomes a change request, and the whole import is one batch in the inbox.
  - Export of the current filter and sort to CSV or Excel. A file you export can be imported again unchanged.
- **Non-goals**
  - Status changes or retiring members by import. Lifecycle stays with the status buttons, and the status column is ignored on import.
  - Clearing values by import.
  - Locale number parsing in CSV, such as `1.234,56`. Excel cells carry real numbers. A CSV decimal must use a dot, and otherwise the row fails with the normal number error.
  - Several sheets, several entities per file, or saved column mappings.
  - Server-side file upload or storage.
- **Anti-goals**
  - An import that skips any check a normal save runs: field rights, row scope, references, required fields, retired read-only, version, or the approval switch.
  - A blank cell that wipes data.
  - An import that overwrites someone else's edit made between preview and import.
  - A preview or result that reveals members or values the caller can't see.
  - A single bad row blocking the good ones.

## Constraints
- Functions have a 4 MB request limit and a 240 s time limit, so commits go in chunks of at most 500 rows, the same cap as `updateMembers` and `submitChangeRequests`.
- Libraries must be permissive OSS and come in through npm. No CDN.
- `mdm.MemberHistory.channel` already allows `'import'`. `mdm.ChangeRequest.channel` doesn't yet.

## Approaches (picked: A, user 2026-12-07)
- **A. Parse in the browser; check and commit on the server.** **Picked.**
  - The browser reads the file and handles the mapping.
  - New Functions `previewImport` and `importMembers` take up to 500 rows each.
  - Both reuse `checkCreate`, `checkUpdate`, `editMember`, `writeUpdate`, `insertMember` and `submitOne`, so the preview is exactly as strict as the save.
- **B. Parse in the browser; call the existing Functions.**
  - Less server code.
  - The preview can't see rights, scope or server validation, so it would promise rows that the save then rejects.
  - Creates would go one call per row.
- **C. Upload the file and parse it on the server.**
  - Hits the 4 MB limit, puts a parser in the Functions runtime, and needs file storage. No gain.

## Design

### Libraries (builder call)
- `read-excel-file` (read `.xlsx`), `write-excel-file` (write `.xlsx`) and `papaparse` (CSV). All MIT, in `frontend` only.
- SheetJS is out: its npm copy is stuck on 0.18.5. ExcelJS is out: it's about 22 MB unpacked.

### Server

#### Shared types (`shared/src/mdm.ts`)
- `ImportRow = { code: string; name?: string; version?: number; values: Record<string, MemberValue> }`
  - `name` and value keys are present only for mapped, non-blank cells.
  - `version` is present only when the file has a mapped Version column and the cell isn't blank (user, 2026-12-07). It protects against edits made between export and import.
- `ImportPreviewRow`, one of:
  - `{ code; action: 'create' | 'update' | 'unchanged'; baseVersion: number | null; changes: { field: string; from: MemberValue | null; to: MemberValue }[] }`
  - `{ code; action: 'error'; errors: FieldError[] }`
  - `field` is `'name'` or an attribute code.
- `ImportCommitRow = ImportRow & { expectedVersion: number | null }`
  - `null` means create.
- `ImportResult = { batchId: string | null; rows: ({ code; ok: true; action: 'created' | 'updated' | 'requested' } | { code; ok: false; errors: FieldError[] })[] }`

#### `previewImport`
- Input: `EntityRef & { rows: ImportRow[] }`. Output: `Result<ImportPreviewRow[]>`.
- At most 500 rows. Malformed rows fail the whole call up front, as in `updateMembers`.
- Context:
  - Direct entities need `write` access.
  - Approval entities need `submit`.
  - With neither, the whole call is refused.
- Each row is checked in its own transaction, which is always rolled back. Steps per row:
  1. **Find the member** with `readRow` in the caller's scope.
     - If found, it's an update.
     - If not found, it's a create, and `checkCreate` runs.
     - A code that exists outside the caller's scope gives `checkCreate`'s existing "A member with this code already exists". That is the same answer `createMember` gives today, so no new oracle.
     - **File version (updates):** if the row has a `version` and it differs from the stored version, the row is a `conflict` error: "Changed since your export (version N, now M)". If a create row has a `version`, it's ignored.
  2. **Drop equal values (updates only).**
     - Compare after normalising both sides through `coerce`. That covers decimals, reference codes, and dates with or without a time (builder call). Remove given fields whose value already equals the stored value.
     - Fields the caller can't read are **never** dropped. Dropping them would reveal the hidden value. They stay in and fail with the normal `forbiddenField` error.
     - This is why an exported file, with read-only columns in it, re-imports cleanly.
  3. **Nothing left:** the row is `unchanged`.
  4. **Otherwise** run the real checks:
     - direct entities: `checkUpdate` with `editMember`;
     - approval entities: `propose`, as `submitOne` does without the insert. `propose` does **not** catch an open request, because only the unique index `UX_ChangeRequest_open` does that, and only on insert. So the preview also checks explicitly for a pending request on the member (update), or a pending create of the same code. Those give "A change is already pending for this member" and "A member with this code is already requested".
     - **Your own earlier import still pending (builder call):** the rows fail with the pending error, the same rule as everywhere else. The steward edits or withdraws the open request first. Updating your own pending requests in place is out of scope for now.
  5. **Return** the action, `baseVersion` (the stored version, `null` for creates) and `changes`, with `from` masked like the stored row. A `from` the caller can't read never appears.
- Unexpected errors on a row become a row error ("Could not be checked, try again") and are logged. The batch goes on.
- shortcut: one transaction per row costs round trips. 500 rows is fine locally. Measure on Fabric in phase 5.

#### `importMembers`
- Input: `EntityRef & { rows: ImportCommitRow[]; batchId?: string }`. Output: `Result<ImportResult>`.
- Same validation, cap, context and "drop equal values" step as the preview.
- **Direct entities:**
  - Creates use `checkCreate` and `insertMember`.
  - Updates use `checkUpdate`, `editMember` and `writeUpdate` with `expectedVersion`.
  - History channel `import`.
  - One transaction per row. Each row commits or fails on its own.
- **Approval entities:**
  - Kind `create` or `update` requests via `submitOne`, with request channel `import`.
  - **Batch:** the first chunk gets a new `batchId`, which comes back in `ImportResult`. Later chunks pass it in.
  - The server accepts a passed `batchId` only if every existing request with that id was requested by the caller in this entity. Otherwise the whole call fails with `invalid`.
  - Direct entities return `batchId: null`.
- **Conflicts:**
  - An update whose `expectedVersion` is out of date fails with the normal `conflict`.
  - A create whose code appeared since the preview fails with `duplicate`.
- An unchanged row (nothing left after dropping) is reported ok with action `updated`, and nothing is written. The client never sends rows the preview marked `unchanged`.
- Missing and out-of-scope members get "You cannot change this member", and unexpected errors get "Could not be saved, try again". Both are copied from `updateMembers`.

#### Data (migration 5)
- Allow `'import'` in `mdm.ChangeRequest.channel`:
  - drop `CK_ChangeRequest_channel`;
  - re-add it with `('ui','grid','import','api','rollback')`.
- The functions' `Channel` type in `member-core.ts` gains `'import'`. `channelOf` stays as it is: callers can't pick `import`, only the import Functions use it.

### UI

#### Entry points
- **Import:** an "Import" button in the entity workspace toolbar, next to the grid actions. Shown when the caller can write (direct) or submit (approval).
- **Export:** an "Export" button for anyone who can read the entity.

#### Import wizard
A wide house `Dialog` with four steps.

**1. File**
- Pick or drop a `.xlsx` or `.csv` file. Excel files use the first sheet. papaparse auto-detects the CSV delimiter (`;` from German Excel, or `,`) and handles UTF-8 with or without BOM.
- The first row is the header.
- Up to 10,000 data rows on direct entities. shortcut: larger files are refused with a message; raise the cap after measuring on Fabric.
- **Approval entities: up to 500 data rows** (user, 2026-12-07). The inbox decides at most 500 requests at once, so one import stays one decision. Larger files get "Split the file: at most 500 rows on entities that need approval". Approving or rejecting a whole batch beyond that is out of scope until a client needs it.
- Empty rows are dropped.

**2. Map columns**
- One line per file column: header, a sample value, and a select with Ignore, Code, Name, Version, or a writable attribute (`access === 'write'`).
- A Version cell that isn't a whole number makes the row an error. Status is never a target.
- **Auto-match:** case-insensitive on code or name, so exported headers match.
  - A header matching more than one target stays Ignore, and the steward picks (builder call).
- Code must be mapped exactly once. No other target may be mapped twice.
- **Unmapped columns** are left untouched on existing members.

**3. Preview**
- **Before sending, the client:**
  - trims cells;
  - treats a blank cell as "not given";
  - turns Excel dates into `yyyy-mm-dd`, or a full ISO timestamp when the cell has a time;
  - turns numbers into numbers and booleans into booleans, unless the mapped attribute is text, in which case the cell is sent as text;
  - sends everything else as text for `coerce` to judge.
- **Duplicate codes in the file:** a code that appears more than once is an error on each of its rows ("Appears more than once in the file"), and those rows are never sent.
- **Sending:** rows go in chunks of 500 to `previewImport`, with progress shown.
- **Counts:** N create · N update · N no change · N errors.
- **Table:** row number, code, action, and changes as `Field: old → new`, or the error messages. Includes a "Show errors only" filter.
- The import button reads "Import N rows" (creates plus updates). It's disabled at 0.

**4. Import**
- Chunks of 500 go to `importMembers` with each row's `baseVersion`, and the `batchId` is threaded through.
- **Rows that fail now** (conflict, or a new pending request) join the failed list.
- **Cancel:** stops after the current chunk. Rows already sent stay imported, and the done step says so.

**Done**
- Counts: created / updated / submitted for approval / failed.
- "Download failed rows": a CSV with the original columns plus an `Error` column. It includes the preview errors, the in-file duplicates and the commit failures, so the steward can fix it and import that file.
- On approval entities, a link to the inbox.

#### Export
- Pages through `queryMembers` with the workspace's current filter and sort, with progress and cancel.
- **Columns:** Code, Name, Status, Version, then every attribute the caller can read, headed by attribute name.
- Version lets the import catch edits made after the export (user, 2026-12-07).
- **Date attributes** are stored with a time (`datetime2(3)`):
  - written as `yyyy-mm-dd` when the time is midnight UTC;
  - otherwise as the full ISO timestamp (CSV), or a date-time cell (Excel).
  - A round trip never changes a stored time (builder call).
- **Masked attributes** are left out.
- **Reference (parent-child) attributes** are written as the target member's code. That covers B-10's hierarchy export.
- **CSV:** UTF-8 with BOM, comma, RFC 4180 quoting via papaparse, dates `yyyy-mm-dd`, decimals with a dot.
- **Excel:** typed cells (number, date, boolean) via `write-excel-file`.
- **File name:** `<model>_<entity>_<yyyy-mm-dd>.csv|xlsx`.

### Tests
- **Functions** (rayfin-local + SQL Server, like the 3b/3c tests):
  - preview actions: create, update, unchanged and error;
  - no `from` leak for masked fields, and hidden fields never dropped;
  - out-of-scope code;
  - pending request;
  - commit: direct, and approval with a batch over two chunks;
  - foreign `batchId` refused;
  - conflict after preview;
  - stale file version → conflict;
  - pending request and pending create caught in preview;
  - a date with a time round-trips unchanged;
  - history and request channel `import`;
  - migration 5.
- **Frontend:**
  - the parsing helpers: CSV delimiter, BOM, Excel dates, blanks, in-file duplicates;
  - the auto-mapping;
  - failed-rows CSV;
  - export rows;
  - a wizard flow test with mocked `mdm`.

## Left to the builder
- The component split and file names under `frontend/src/mdm/import/`.
- Exact copy, layout and progress visuals, within the house UI kit.
- Whether the preview table uses the house `data-table` or AG Grid.
- How chunk progress is shown.
