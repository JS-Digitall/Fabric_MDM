# Phase 4b: Duplicate Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins define per-entity duplicate rules (exact / normalized / fuzzy fields); the member form, the member page and the import preview flag existing members that match, without ever blocking a save.

**Architecture:** Rules are metadata in `mdm.DuplicateRule` (migration 6), loaded with the entity (`EntityMeta.duplicateRules`) and served on `EntityDto`. A pure matcher (`functions/src/mdm/duplicates.ts`) keys and compares values; `duplicate-functions.ts` holds the rule CRUD Functions and `findDuplicates`, which reads a narrow, scope-limited pool from the entity table (SQL prefilter on exact fields when every rule has one). `previewImport` loads one pool per call and adds `duplicates` to create/update rows.

**Tech Stack:** TypeScript, Rayfin Functions (`udf.func`), mssql / SQL Server, React 19, Vitest + Testing Library + vitest-axe. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-08-phase4b-duplicate-rules-design.md`

## Global Constraints

- Methods: `exact`, `normalized`, `fuzzy`. Fuzzy only on `name` and `text` attributes; `threshold` only on fuzzy, 0.5–1, default **0.85**.
- Rules: at most **10** per entity; **1–5** fields; field is `name` or an attribute code of the entity, never `code`, no field twice; rule name 1–200 chars, unique per entity case-insensitively.
- Validation copy (FieldError `invalid` unless noted):
  - `name` (`required`): `Name is required (max 200 characters)`; `name` (`duplicate`): `A rule with this name already exists`
  - `fields`: `Use 1 to 5 fields`; `fields.{i}`: `Unknown field {field}` · `{field} is used twice` · `Similar matching only works on text` · `Similarity must be between 50% and 100%`
  - `null`: `At most 10 rules per entity`; unknown `id` on save/delete: `fe('id', 'invalid', 'Unknown rule')`
- Blank (null, `''`, whitespace) never matches. Retired members and the candidate's own code are never candidates.
- Rules whose fields are not all `name` or in `policy.readEverywhere` are skipped for that caller. Pool = caller's read scope only.
- Scan cap **50,000** rows (`TOP 50001`, ordered by code); over → `truncated: true`. Up to **20** matches from `findDuplicates`, **5** codes per import row. Levenshtein only when both strings ≤ 200 chars; longer compare as normalized.
- Auth: rule CRUD needs `admin` (`requireScope(caller, model, entity, 'admin', scopeAttrs)`); `findDuplicates` needs `read`. Forbidden throws `Error('Forbidden: …')` like elsewhere.
- Contract: new Functions go into `MdmFunctionsSchema` and `MDM_FUNCTION_NAMES` (`app/packages/tests/src/contract.test.ts`); register the file in `function_app.ts`.
- Never edit migrations 1–5. UI only from `@/ui`, per `DESIGN.md`; states not by colour alone.
- Integration tests: start `rayfin-local serve -C app --reset` with `MDM_SQL_CONNECTION` from `packages/tests/.env.local`; run with `RAYFIN_API_URL` set if 7171 is taken.

## Review Focus

1. **Case and accents in exact match** — "ACME" vs "acme" must match `exact` (DB collation is case-insensitive); "Müller" vs "Muller" only `normalized`. Test in Task 1.
2. **Hidden-field oracle** — a rule on a sensitive field the caller can't read must not narrow results. Integration test in Task 3.
3. **Self-match on edit** — the member being edited must not list itself. Integration test in Task 3; UI passes `code`.
4. **Decimals / dates written differently** — `12.50` vs `12.5`, `2024-01-01` vs `2024-01-01T00:00:00.000Z` must match exact. Test in Task 1.
5. **Failed check in the form** — a rejected `findDuplicates` shows nothing and Save still works. Frontend test in Task 5.

---

### Task 1: Shared types and the pure matcher

**Files:**
- Modify: `app/packages/shared/src/mdm.ts` (types near `EntityDto`; `duplicates?` on create/update `ImportPreviewRow`; schema entries)
- Create: `app/packages/functions/src/mdm/duplicates.ts`
- Test: `app/packages/tests/src/duplicates.test.ts` (unit project)

**Interfaces:**
- Produces (shared):
  - `type MatchMethod = 'exact' | 'normalized' | 'fuzzy'`
  - `interface DuplicateRuleField { field: string; method: MatchMethod; threshold?: number }`
  - `interface DuplicateRuleDto { id: string; name: string; fields: DuplicateRuleField[] }`
  - `interface DuplicateMatch { code: string; name: string | null; status: MemberStatus; score: number; rules: string[] }`
  - `interface DuplicateResult { matches: DuplicateMatch[]; truncated: boolean }`
  - `EntityDto.duplicateRules: DuplicateRuleDto[]`
- Produces (`duplicates.ts`):
  - `normalize(s: string): string`
  - `similarity(a: string, b: string): number` (0..1)
  - `type KeyType = DataType` (`name` is `'text'`)
  - `valueKey(type: DataType, method: MatchMethod, v: unknown): string | null`
  - `interface PoolRow { code: string; name: string | null; status: MemberStatus; values: Record<string, MemberValue> }`
  - `matchDuplicates(rules: DuplicateRuleDto[], types: Record<string, DataType>, candidate: { code?: string; name: string | null; values: Record<string, MemberValue> }, pool: PoolRow[]): DuplicateMatch[]` — sorted score desc, then code; excludes retired and `candidate.code` (case-insensitive). `types` maps `name` → `'text'` and each attribute code to its type.
  - `ruleErrors(attrs: AttributeDto[], others: DuplicateRuleDto[], input: { name: unknown; fields: unknown }): FieldError[]` — `others` = the entity's other rules (for name uniqueness and the cap is checked by the caller).
  - `ruleFields(rules: DuplicateRuleDto[]): string[]` — distinct fields used.

- [ ] **Step 1: Write failing unit tests** (`describe('duplicate matcher')`):
  - `normalize('  ACME  GmbH. ')` → `'acme gmbh'`; `normalize('Müller & Söhne')` → `'muller sohne'`.
  - `similarity('acme', 'acme')` = 1; `similarity('acme gmbh', 'acme gmbx')` ≈ 0.889 (`toBeCloseTo(8/9)`); `similarity('', '')` = 1.
  - `valueKey('text','exact','ACME ')` = `'acme'`; `valueKey('text','exact','Müller')` ≠ `valueKey('text','exact','Muller')`; `valueKey('text','normalized','Müller')` = `'muller'`; `valueKey('decimal','exact','12.50')` = `valueKey('decimal','exact','12.5')`; `valueKey('date','exact','2024-01-01T00:00:00.000Z')` = `'2024-01-01'`; `valueKey('text','exact','  ')` = null; `valueKey('int','exact',null)` = null; `valueKey('bool','exact',false)` = `'false'`.
  - `matchDuplicates`: a two-field rule matches only when both fields match; two rules, either matches → `rules` lists every matching rule name; fuzzy at 0.85 matches `'Acme Trading GmbH'`/`'Acme Tradng GmbH'`, not `'Acme'`/`'Beta'`; score is the lowest field score of the best rule; blank candidate field → no match; retired pool row excluded; own code `'c1'` excluded when candidate code is `'C1'`.
  - `ruleErrors` for each copy string in Global Constraints (unknown field, `code` field → unknown, twice, fuzzy on int, threshold 0.4, 0 fields, 6 fields, blank name, name clash with `others` ignoring case); valid input → `[]`.
- [ ] **Step 2:** Run `npm run -w @rayfin-app/tests test -- --project unit duplicates` → FAIL (module missing).
- [ ] **Step 3:** Add the shared types, then implement `duplicates.ts`. Exact text key = trimmed lower-case; decimal key = same rules as `decimalKey` in `import-functions.ts` (move it into `duplicates.ts` and import it back there); date key = `yyyy-mm-dd` when midnight UTC else ISO; reference = lower-case; normalized on non-text = exact. Levenshtein: two-row DP.
- [ ] **Step 4:** Run the unit tests → PASS. Run `npm run typecheck` from `app/` → errors only where `EntityDto` literals lack `duplicateRules` (fixed in Tasks 2 and 5); fix fixtures/tests by adding `duplicateRules: []`.
- [ ] **Step 5:** Commit `feat(4b): duplicate matcher and shared types`.

### Task 2: Migration 6 and loading rules with the entity

**Files:**
- Modify: `app/packages/functions/src/migrations/index.ts` (version 6, the `CREATE TABLE mdm.DuplicateRule` from the spec plus `CREATE INDEX IX_DuplicateRule_entity ON mdm.DuplicateRule (entityId)`)
- Modify: `app/packages/functions/src/mdm/catalog.ts` (`loadEntity`, `loadAll` fill `duplicateRules`, ordered by name)
- Modify: `app/packages/functions/src/mdm/catalog-functions.ts` (`entityDto` passes `duplicateRules: meta.duplicateRules`)
- Test: `app/packages/tests/src/duplicates.int.test.ts` (new), and the migration version assertion if a test pins the latest version (grep `version` in `migrate*.test.ts`).

**Interfaces:**
- Produces: `EntityMeta.duplicateRules: DuplicateRuleDto[]` (inherited from `EntityDto`); `parseRule(row: { id: string; name: string; fields: string }): DuplicateRuleDto`.

- [ ] **Step 1:** Failing integration test `catalog carries duplicate rules`: as admin create model+entity (pattern of `import.int.test.ts`), insert a rule row with `sqlAdmin()`, `getCatalog` → entity has `duplicateRules: [{ id, name, fields }]`; a fresh entity has `[]`.
- [ ] **Step 2:** Run `npm run -w @rayfin-app/tests test -- duplicates.int` → FAIL.
- [ ] **Step 3:** Implement migration and loading.
- [ ] **Step 4:** Rebuild functions (`npm run -w rayfin-functions build`; serve picks it up), rerun → PASS.
- [ ] **Step 5:** Commit `feat(4b): migration 6 and rules on the catalog`.

### Task 3: Rule CRUD and `findDuplicates`

**Files:**
- Create: `app/packages/functions/src/mdm/duplicate-functions.ts`; register in `app/packages/functions/src/function_app.ts`
- Modify: `app/packages/shared/src/mdm.ts` schema; `app/packages/tests/src/contract.test.ts` names
- Test: `app/packages/tests/src/duplicates.int.test.ts`

**Interfaces:**
- Produces (shared schema):
  - `saveDuplicateRule: { input: { input: EntityRef & { id?: string; name: string; fields: DuplicateRuleField[] } }; output: Result<DuplicateRuleDto> }`
  - `deleteDuplicateRule: { input: { input: EntityRef & { id: string } }; output: Result<null> }`
  - `findDuplicates: { input: { input: EntityRef & { code?: string; name?: string | null; values: Record<string, MemberValue> } }; output: DuplicateResult }`
- Produces (functions): `visibleRules(c: Ctx): DuplicateRuleDto[]`; `loadPool(c: Ctx, rules: DuplicateRuleDto[], prefilter: Record<string, unknown> | null, excludeCode?: string): Promise<{ rows: PoolRow[]; truncated: boolean }>` (prefilter = the candidate's coerced values incl. `name`; null = no value filter); `keyTypes(meta: EntityMeta): Record<string, DataType>`.

- [ ] **Step 1:** Failing integration tests (one `describe('duplicate rules')`, entity `Customer` with `city text`, `vat text` sensitive, `credit decimal`, scope attr `region` reference):
  - `admin saves, replaces and deletes a rule` (returned dto; catalog reflects each step).
  - `steward cannot save a rule` → rejects `/Forbidden/`.
  - `invalid rule is refused with field errors` (fuzzy on `credit` → `fields.0`).
  - `eleventh rule is refused`.
  - `exact rule finds case-different name` ("ACME" vs stored "Acme"), `normalized rule finds punctuation-different name`, `fuzzy rule finds a typo`; score and `rules` set.
  - `prefiltered and full-scan paths agree`: same data, rule A exact-only vs rule A + a fuzzy-only rule B on a non-matching field → same match for A.
  - `own code and retired members are not returned`.
  - `out-of-scope member is not returned` (steward scoped to region R1; match in R2).
  - `rule on a field the caller can't read is skipped` (rule on `vat` exact: admin finds the match, readonly user without vat access gets `[]`).
  - `blank candidate values match nothing`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Save/delete: `context(ctx, m, e, 'admin')`; validate with `ruleErrors` (others = rules except `id`); cap 10 on create; `inTx`; store `fields` JSON of `{field, method, threshold?}` with threshold defaulted to 0.85 for fuzzy; `updatedBy = caller.email`. Find: `context(..., 'read')`; coerce each candidate value with `coerce(toField(attr), v)` (failures → null); `visibleRules`; drop rules with any blank key; prefilter only if every remaining rule has an exact field; query builds `WHERE status <> 'retired' AND (scope) AND [code] <> @own AND ((exact AND …) OR …)` via `ParamBag` — build the whole text before `bindParams`; `TOP 50001 … ORDER BY [code]`; map with `toMember`; `matchDuplicates(...).slice(0, 20)`.
- [ ] **Step 4:** Build functions, add names to `contract.test.ts`, run int + unit → PASS.
- [ ] **Step 5:** Commit `feat(4b): duplicate rule and findDuplicates Functions`.

### Task 4: Import preview flags duplicates

**Files:**
- Modify: `app/packages/functions/src/mdm/import-functions.ts` (`previewImport` only)
- Test: `app/packages/tests/src/duplicates.int.test.ts`

**Interfaces:**
- Consumes: `visibleRules`, `loadPool`, `keyTypes`, `matchDuplicates`.
- Produces: `ImportPreviewRow` create/update gains `duplicates?: string[]`.

- [ ] **Step 1:** Failing test `import preview flags rows that match existing members`: rule on name normalized; existing `C1 "Acme GmbH"`; preview rows `N1 "ACME GmbH."` (create → `duplicates: ['C1']`), `N2 "Other"` (create, no `duplicates` key), `C1` update of `city` (no self flag).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** After classification, if `visibleRules(c)` is non-empty, `loadPool(c, rules, null)` once; for each create/update row match the candidate = `{ code, name: to.name ?? stored name, values: stored values merged with `to.values` }` — carry the merged candidate out of `checkRow` as an optional 3rd return (e.g. `checkRow` returns the row plus `candidate`, stripped before returning) or recompute from `changes`; set `duplicates` to the first 5 codes when any. Pool failure → log and leave rows unflagged.
- [ ] **Step 4:** Build, run → PASS; rerun `import.int.test.ts` → PASS (no regressions).
- [ ] **Step 5:** Commit `feat(4b): flag possible duplicates in the import preview`.

### Task 5: UI — designer rules, member notice, import preview

**Files:**
- Create: `app/packages/frontend/src/mdm/DuplicateRules.tsx` (designer section), `app/packages/frontend/src/mdm/DuplicateNotice.tsx` (member form)
- Modify: `CatalogDesigner.tsx` (render `<DuplicateRules>` in `EntityCard` when `entity.canAdmin`), `MemberDetail.tsx` (render `<DuplicateNotice>` under the field grid when `entity.duplicateRules.length`), `import/ImportWizard.tsx` (count + row note), `fixtures.ts` (`duplicateRules`)
- Test: co-located `*.test.tsx` following existing frontend tests (axe included)

**Interfaces:**
- `DuplicateRules({ model: ModelDto; entity: EntityDto; onSaved: () => void })`
- `DuplicateNotice({ modelCode: string; entityCode: string; code?: string; name: string; values: Record<string, MemberValue>; rules: DuplicateRuleDto[] })` — debounce **500 ms** on the rule fields' values; skip when all are blank; swallow errors.
- Copy: section heading `Duplicate rules`; hint `Members that match any rule are flagged as possible duplicates. Nothing is blocked.`; method labels `Exact`, `Ignore case and punctuation`, `Similar`; `Similarity %` (default 85); buttons `Add rule`, `Add field`, `Remove`, `Save rule`, `Edit`, `Delete`; rule line `{name}: {Field} ({method label}[ ≥ {n}%]) + …`; notice title `Possible duplicates`, items `{code} · {name} · {score%}` linking to the member route, `and {n} more` after 5, `Only the first 50,000 members were checked.` when truncated; import `{n} possible duplicates` in the counts and `Possible duplicate of {codes}` per row.

- [ ] **Step 1:** Failing tests: designer lists a rule line, adds a rule (calls `saveDuplicateRule` with the form), shows `Similarity %` only for Similar, deletes after confirm, shows server field error; notice appears after debounce with links and "and N more", stays empty on rejection and on blank fields, passes `code` when editing; import preview shows the duplicate count and row note. All pass axe.
- [ ] **Step 2:** Run `npm test` in `app/packages/frontend` (or root `npm test`) → FAIL.
- [ ] **Step 3:** Implement with `@/ui` (`Field`, `controlClass`, `Button`, `InlineConfirm`, `Notice tone="warning"`, `FormErrors`, `useAction`).
- [ ] **Step 4:** Run frontend tests → PASS.
- [ ] **Step 5:** Commit `feat(4b): duplicate rules UI`.

### Task 6: Gates and docs

**Files:** `PRODUCT.md`, `README.md`, `docs/superpowers/specs/2026-12-06-fabric-mdm-design.md` (§8 status), `app/AGENTS.md` if it lists Functions/migrations.

- [ ] **Step 1:** From `app/`: `npm run typecheck`, `npm run build`, `npm run lint`, `npm test`, integration suite — all green.
- [ ] **Step 2:** Docs: B-11 shipped in 4b; "Next: Phase 4c (documented API)".
- [ ] **Step 3:** Commit `docs(4b): mark duplicate rules shipped`.
