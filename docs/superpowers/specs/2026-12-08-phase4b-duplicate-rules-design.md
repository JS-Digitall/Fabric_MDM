# Phase 4b: duplicate rules (design)

Phase 4 (Data in/out) ships in three pieces: 4a import and export (shipped), **4b duplicate rules** (this doc), 4c documented API. Requirement: **B-11** — possible duplicates are flagged using configurable matching rules (good to have). The overall design rated it 🟡: "Configurable exact/normalized/fuzzy rules in a Function. Fuzzy over large entities is slow."

The product owner was not available while this was written. Every decision below that did not come from an earlier spec or PRODUCT.md is marked **(assumption)** so it can be checked; the list is repeated at the end.

## Intent
- Stewards create and import members all day. The commonest data-quality failure in MDM is the same customer or supplier entered twice under two codes ("ACME GmbH" vs "Acme GmbH." vs "Acme Gmbh"). The member code is already unique, so duplicates are always *different codes* with *similar values*.
- B-11 says duplicates are **flagged**, not blocked. The steward decides; the app points.
- Administrators configure the rules per entity, as data, like everything else client-specific (§1 of the overall design: no client-specific code).

## Goals, non-goals, anti-goals
- **Goals**
  - Admins define up to 10 duplicate rules per entity in the designer. A rule is 1–5 fields, each compared **exactly**, **normalized** or **fuzzy**. A rule matches when all its fields match; a member is a possible duplicate when any rule matches.
  - The member form flags possible duplicates while a steward creates or edits a member, and on an existing member's page.
  - The import preview flags rows that look like existing members.
  - Matching runs server-side and never reveals a member or value the caller cannot see.
- **Non-goals**
  - Blocking saves on a duplicate, or any "must be unique" rule beyond the code. (assumption: B-11 says "flagged")
  - Merging members, survivorship, or marking two members as "not a duplicate". (assumption)
  - An entity-wide duplicate report (all pairs). Fuzzy matching all pairs is O(n²); it belongs with publication/ops work when a client asks. (assumption)
  - Duplicates inside one import file other than repeated codes (4a already catches those). (assumption)
  - Phonetic matching (Soundex, Kölner Phonetik), token reordering, address parsing.
- **Anti-goals**
  - A match that reveals a member outside the caller's row scope, or a value of a field the caller can't read.
  - A rule that matches on empty values (every member with a blank city "matches" every other).
  - A slow form: checks must not run on every keystroke, and a failed check must never block saving.

## Constraints
- Functions: 240 s timeout, ~4 MB payload. SQL Server collation is case-insensitive.
- No server-side scheduler (B-18), so no background indexing jobs.
- Rules are entity metadata: stored in the `mdm` schema, served with the catalog, changed only by administrators of the entity.

## Approaches (picked: A, builder call)
- **A. Rules as metadata; matching in a Function in TypeScript over a narrow scan of the entity table.** **Picked.**
  - One pure matcher (`duplicates.ts`) used by the form check and the import preview, so they always agree.
  - Exact fields become a SQL prefilter when every rule has one, so the common rule ("Tax ID exact") is an index-friendly lookup. Otherwise the scan reads only the rule fields of non-retired members in the caller's scope, capped at 50,000 rows.
  - Easy to unit test, identical on SQL Server and Fabric SQL.
- **B. Matching in T-SQL** (`SOUNDEX`/`DIFFERENCE`, computed normalized columns).
  - Fast for exact and normalized. SQL Server has no edit distance, and `SOUNDEX` is English-only and poor on company names. Computed columns would mean DDL on every rule change. Rejected.
- **C. A precomputed match-key table** (`mdm.MatchKey`, maintained on every write).
  - Fast lookups at any size, but every write path (form, grid, import, approval, rollback, future API) must maintain it, and fuzzy still needs a candidate scan. Too much surface for a "good to have". Revisit if the 50,000-row cap bites on Fabric (phase 5).

## Design

### Rule model (shared types)
```ts
type MatchMethod = 'exact' | 'normalized' | 'fuzzy';
interface DuplicateRuleField { field: string; method: MatchMethod; threshold?: number } // field: 'name' or an attribute code
interface DuplicateRuleDto { id: string; name: string; fields: DuplicateRuleField[] }
interface DuplicateMatch { code: string; name: string | null; status: MemberStatus; score: number; rules: string[] }
```
- `EntityDto.duplicateRules: DuplicateRuleDto[]` (every reader gets them: rule definitions are not sensitive, and the form needs them to know whether to check).
- **Validation** (server): rule name 1–200 chars, unique per entity (case-insensitive); 1–5 fields; each field is `name` or an attribute code of the entity, no field twice; `code` is not allowed (already unique); `fuzzy` only on `name` and text attributes; `threshold` only on fuzzy, 0.5–1, default 0.85; at most 10 rules per entity.
- An attribute can't be deleted today, so rules can't dangle. (If deletion arrives, it must drop the field from rules.)

### Matching (pure, `functions/src/mdm/duplicates.ts`)
- **Value key** per field and method:
  - Blank (null, empty or whitespace) → no key; a field without a key on either side never matches.
  - `exact`: text trimmed and lower-cased (the database collation ignores case, so "exact" means what SQL calls equal); decimals in canonical form (no trailing zeros); dates as `yyyy-mm-dd` when midnight, else the ISO time; references lower-cased; ints and bools as text.
  - `normalized`: text through `normalize`: Unicode NFKD, combining marks removed (é → e), lower-case, every run of characters that are not letters or digits becomes one space, trimmed. "ACME GmbH." and "Acme  Gmbh" agree. Non-text types: same as exact.
  - `fuzzy`: the normalized text; similarity = 1 − Levenshtein(a, b) / max(len a, len b); matches when ≥ threshold. 
- **Score:** a field's score is 1 for exact/normalized, the similarity for fuzzy. A rule's score is its lowest field score. A member's score is its best matching rule's score; `rules` lists the names of all rules that matched.
- Levenshtein is capped: strings over 200 characters compare as normalized only (builder call, keeps the scan bounded).

### Who sees what
- `findDuplicates` needs **read** on the entity; the pool is the caller's **read** row scope. Out-of-scope members are never candidates.
- A rule is applied for a caller only if each of its fields is `name` or an attribute in the caller's `readEverywhere` set (readable in every group they read the entity through). Otherwise the rule is skipped silently. Without this, "matches on Tax ID" would confirm a hidden Tax ID value.
- Retired members are not candidates (assumption: they are history, not live data; a steward re-creates rather than revives).
- The candidate's own code is excluded.

### Functions
- `saveDuplicateRule(EntityRef & { id?: string; name: string; fields: DuplicateRuleField[] }) → Result<DuplicateRuleDto>` — create (no `id`) or replace. Needs **admin** on the entity.
- `deleteDuplicateRule(EntityRef & { id: string }) → Result<null>` — needs admin.
- `findDuplicates(EntityRef & { code?: string; name?: string | null; values: Record<string, MemberValue> }) → { matches: DuplicateMatch[]; truncated: boolean }`
  - Rules left after the visibility filter whose fields all have a key on the candidate. None left → `{ matches: [], truncated: false }`, no query.
  - **Prefilter:** if every remaining rule has an `exact` field, the SQL `WHERE` is the OR over rules of the AND of their exact fields (`[f] = @v`, parameterized). Otherwise no value prefilter.
  - Always: `status <> 'retired'`, the caller's read scope predicate, `code <> @own` when given. Selects only `code, name, status`, `scope1..3` and the rule fields. `TOP 50001`; over 50,000 rows → `truncated: true` and only the first 50,000 (by code) are checked. shortcut: measure on Fabric in phase 5.
  - Returns up to 20 matches, by score descending then code.
  - Values are coerced like a save (`coerce`) before keying; a value that wouldn't coerce has no key.
- **Rule changes** are not security events, so they don't go to `mdm.SecurityLog` (builder call). `mdm.DuplicateRule` keeps `updatedBy`/`updatedAt`.

### Import preview
- `ImportPreviewRow` for `create` and `update` gains `duplicates?: string[]` — up to 5 codes of existing members that match the row as it would be saved (create: the checked values; update: the stored row merged with the changes). Missing when there are none.
- One pool per `previewImport` call (read scope, no value prefilter, same 50,000 cap), so 500 rows don't scan 500 times. The row's own code is excluded.
- Informational only: `importMembers` is unchanged and imports flagged rows like any other.

### Data (migration 6)
```sql
CREATE TABLE mdm.DuplicateRule (
  id uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
  entityId uniqueidentifier NOT NULL REFERENCES mdm.Entity(id),
  name nvarchar(200) NOT NULL,
  fields nvarchar(4000) NOT NULL,          -- JSON DuplicateRuleField[]
  updatedBy nvarchar(254) NOT NULL,
  updatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_DuplicateRule_entity_name UNIQUE (entityId, name))
```
`applyAppGrants` already grants DML on every `mdm` table.

### UI
- **Designer** (`CatalogDesigner`, entity card, admins only): a "Duplicate rules" section.
  - Each rule as one line: `Same company: Name (fuzzy ≥ 85%) + City (normalized)`, with Edit and Delete (InlineConfirm).
  - "Add rule" opens an inline form: rule name; up to 5 field lines (field select: Name and the attributes; method select: Exact, Ignore case and punctuation, Similar; "Similarity %" number input only for Similar, default 85); Add field / Remove; Save rule. Server errors show with `FormErrors`.
  - Hint text: "Members that match any rule are flagged as possible duplicates. Nothing is blocked."
- **Member form** (`MemberDetail`), when the entity has rules:
  - On an existing member's page, and while creating or editing (500 ms after the last change to a field used by any rule), it calls `findDuplicates` with the form's values.
  - Matches show in a warning `Notice` under the fields: "Possible duplicates" and up to 5 links `CODE · Name · 92%`, then "and N more". Truncated scans add "Only the first 50,000 members were checked."
  - A failed check shows nothing (it is a hint, not a gate) and never blocks Save.
  - The check is skipped when every rule field in the form is blank.
- **Import wizard preview**: the counts line adds "N possible duplicates"; a flagged row shows "Possible duplicate of A, B" (warning colour) under its changes. Nothing else changes.

### Tests
- **Unit** (`tests/src/duplicates.test.ts`): `normalize` (accents, punctuation, spacing, case), similarity, value keys per type, blank never matches, all fields of a rule must match, any rule matches, score and rule names, rule validation messages.
- **Integration** (`tests/src/duplicates.int.test.ts`): migration 6; rule save/replace/delete, admin-only, validation; exact, normalized and fuzzy finds; prefiltered and unfiltered paths give the same answer; out-of-scope member not returned; rule with a sensitive field skipped for a caller who can't read it; retired excluded; own code excluded; catalog carries rules; import preview flags duplicates.
- **Frontend**: designer rule editor (add, edit, delete, fuzzy threshold field), member form notice (debounced, links, failure silent), import preview duplicate text.

## Left to the builder
- Component split and copy within the house UI kit.
- Exact debounce and how the notice animates in (respect reduced motion).

## Assumptions to confirm (product owner not available, 2026-12-08)
1. Flag only; never block a save.
2. No merge, no "not a duplicate" marking, no entity-wide duplicate report in 4b.
3. Retired members are not candidates.
4. Rules with a field the caller can't read everywhere are silently skipped for that caller.
5. Scan cap 50,000 members per check; larger entities get a "truncated" note until measured on Fabric.
6. Rule changes are not written to the security change log.
