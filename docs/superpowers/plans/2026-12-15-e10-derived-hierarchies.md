# E10 Derived Hierarchies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Model administrators define named derived hierarchies over reference attributes; everyone who can read the levels browses them as a tree, reads them through the API, exports them, and administrators publish them; config packages and MDS migration carry them.

**Architecture:** A pure module (`functions/src/mdm/hierarchy.ts`) checks definitions and builds a tree from per-level member rows. The Functions (`hierarchy-functions.ts`) load those rows with the caller's row scope and field access (the same helpers `queryMembers` uses), build the tree in memory, and page it. Publication uses the same loader without caller scope. Definitions live in `mdm.Hierarchy` (migration 17).

**Tech Stack:** TypeScript (ESM), mssql, Rayfin Functions, React 19 (frontend), papaparse / write-excel-file (already installed), vitest.

**Spec:** [docs/superpowers/specs/2026-12-15-e10-derived-hierarchies-design.md](../specs/2026-12-15-e10-derived-hierarchies-design.md)

## Global Constraints

- Definition: `leaf` (the hierarchy's own model) plus 1 to 9 `steps` of reference attributes, bottom up; step *n+1* is an attribute of the entity step *n* references; levels may cross models; at most one recursive (self-referencing) step, and only as the last step.
- Hierarchy `code`: same rules as entity codes (`codeError` in catalog-functions.ts), unique per model, and must not equal an entity code of the same model (and a new entity may not take a hierarchy's code), so `pub.<model>_<code>` cannot name an entity's table.
- Tree: top nodes = members of the top level's entity (recursive top: those whose recursive attribute is empty), then `(none)`. A lower-level member with no visible parent goes under `(none)` (parent empty, retired, outside the caller's row scope, or the reference value hidden by field access). Recursive top: a member not reachable from a root within depth 100 goes directly under `(none)` with no parent and is nobody's child. Every node appears exactly once. Retired members are left out; all other statuses appear. Never return a hidden parent's code.
- Order: children and full read sorted by level descending (top first), then code; keyset cursor on (level, code); `pageSize` clamped to 1–500.
- Visibility: a hierarchy is listed and readable only if `scopeFor(caller, model, entity, 'read', scopeAttrs) !== null` for every level's entity; otherwise absent from `getCatalog` and reads fail with `Refusal` "Hierarchy not found" (same text whether missing or forbidden).
- Save/delete/publish: administrators of the hierarchy's model (`context(..., 'admin')` on the leaf's model, as business rules use); save also requires read permission on every level's entity.
- Errors use `fe(field, code, template, params)`; templates name fields/hierarchies, never member values.
- `// shortcut: the whole tree is built in memory per read; move children to SQL-side paging if the go-live load test says hierarchy reads are too slow` on the loader.
- Functions import only types from `@rayfin-app/shared`. Repo is LF; never rewrite unrelated lines. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Commands from `app/`: unit `npx vitest run --project unit -r packages/tests <file>`; int (rayfin-local + local SQL running, nothing else on the DB concurrently) `npx vitest run --project int -r packages/tests <file>`; frontend `npm test`; `npm run typecheck`.

## Rulings made while planning (spec vs. code)

- P1: The member list already exports CSV and Excel with formula escaping (`frontend/src/mdm/import/export.ts`). E10 only changes masked values to `(hidden)` there, and the hierarchy export reuses the same writer and offers Excel too (the library is already installed). Spec "CSV only" was written before this was found.
- P2: There is no delete-entity Function, so the spec's "deleting an entity a hierarchy uses is refused" has nothing to guard.
- P3: Release notifications do not exist (notify.ts handles change requests only). Hierarchy publication emits outbox kind `hierarchy.published` (entityCode = leaf entity, memberCode = hierarchy code, version = release number) for the Eventstream only.
- P4: The tree is built in TypeScript, not in a recursive CTE: field access depends on each row's scope (`readableIn(policy, scopeOf(...))`), which SQL cannot apply.

## Review Focus

1. **A member whose parent the caller cannot see** (parent outside row scope, reference field hidden): it sits under `(none)` and no response, CSV or error contains the parent's code. Test in Task 3.
2. **A recursive loop or a chain deeper than 100**: the read finishes, loop members sit under `(none)` once each. Test in Task 1 (pure) and Task 3.
3. **Retiring an attribute a hierarchy uses**: refused naming the hierarchy; after deleting the hierarchy it succeeds. Test in Task 2.
4. **A self-referencing MDS entity whose member references a later member**: migration loads all members and the reference. Test in Task 5.
5. **Expanding a node with more than 500 children**: "Show more" pages without repeats or gaps. Test in Task 3 (API, 1,200 children) and Task 6 (UI).

---

### Task 1: Types and the tree builder

**Files:**
- Modify: `app/packages/shared/src/mdm.ts` (types only)
- Create: `app/packages/functions/src/mdm/hierarchy.ts`
- Test: `app/packages/tests/src/hierarchy.test.ts`

**Interfaces:**
- Produces (shared): `HierarchyDefinition { leaf: { modelCode: string; entityCode: string }; steps: { attributeCode: string }[] }`; `HierarchyDto extends HierarchyDefinition { code: string; name: string; description: string | null; updatedBy: string; updatedAt: string }`; `HierarchyParent = { level: number; code: string } | 'none' | null`; `HierarchyNode { level: number; modelCode: string; entityCode: string; code: string; name: string | null; hasChildren: boolean }`; `HierarchyRow { level: number; modelCode: string; entityCode: string; code: string; name: string | null; parentLevel: number | null; parentCode: string | null }`; `ModelDto.hierarchies: HierarchyDto[]`.
- Produces (hierarchy.ts):
  - `interface Level { modelCode: string; entityCode: string; up: string | null; self: string | null }` (`up` = attribute pointing to the next level; `self` = recursive attribute, top level only).
  - `resolveLevels(def: unknown, lookup: (model: string, entity: string) => EntityMeta | undefined): { levels: Level[] } | { errors: FieldError[] }` — checks shape, 1–9 steps, each attribute exists on the current entity, is `dataType 'reference'`, not retired, chains, at most one recursive step and only last. Recursive last step adds no level; it sets `self` on the top level.
  - `interface LevelRow { code: string; name: string | null; up: string | null; self: string | null }` (already masked by the loader: hidden → null).
  - `buildTree(levels: Level[], rows: LevelRow[][]): Tree` with `Tree.children(parent: HierarchyParent): HierarchyNode[]` (sorted, all of them) and `Tree.rows(): HierarchyRow[]` (sorted); `NONE_DEPTH = 100`.
  - `pageOf<T extends { level: number; code: string }>(items: T[], pageSize: number, after?: string): { items: T[]; nextCursor: string | null }` (opaque cursor; bad cursor → `Refusal`).

- [ ] **Step 1: Write failing unit tests** with fake metas: Product(category → Category), Category(parent → Category, group → Group), Group, Customer(country → Country), Country(region → Region), Region, a text attribute `note`, a retired reference `old`.
  - `resolveLevels`: Product→Category ok (2 levels); Customer→Country→Region ok (3 levels); Product→Category→Category(parent) gives 2 levels with `self: 'parent'` on top; errors for 0 and 10 steps, unknown attribute, `note` (not reference), `old` (retired), a step on the wrong entity, a recursive step not last, two recursive steps.
  - `buildTree` (Product→Category): top = categories sorted by code, then `none` only when it has children; product with `up: null` and product whose category is missing from the Category rows are both under `none`; `hasChildren` right on both kinds.
  - recursive (Category self): roots = categories with `self` null; children of a category = sub-categories and its products, sorted level desc then code; loop A→B→A and its child C all under `none` with `parentCode` null; a 101-deep chain puts the 101st under `none`; every code appears once in `rows()`.
  - `rows()`: top nodes `parentLevel`/`parentCode` null; others carry their parent; order level desc then code.
  - `pageOf`: 1,200 items, pageSize 500 → 500/500/200, no repeats, last cursor null; tampered cursor → throws.
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project unit -r packages/tests src/hierarchy.test.ts`
- [ ] **Step 3: Implement** `hierarchy.ts` (pure; BFS from roots for reachability with depth counter).
- [ ] **Step 4: Run, expect PASS**, plus `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(hierarchies): definition checks and tree builder`

### Task 2: Storage, management and catalog

**Files:**
- Modify: `app/packages/functions/src/migrations/index.ts` (version 17), `app/packages/functions/src/mdm/catalog.ts` (`CatalogModel.hierarchies`, loaded in `loadAll`), `app/packages/functions/src/mdm/catalog-functions.ts` (`getCatalog` lists visible hierarchies; retire guard; entity-code clash), both Functions schema maps (`functions/src/types.ts`, `MdmFunctionsSchema` in shared), `docs/api.md`
- Create: `app/packages/functions/src/mdm/hierarchy-functions.ts` (registered like `rule-functions.ts`)
- Test: `app/packages/tests/src/hierarchies.int.test.ts`

**Interfaces:**
- Consumes: `resolveLevels` (Task 1).
- Produces: Functions `saveHierarchy({ modelCode, code, name, description?, leaf, steps }) → Result<HierarchyDto>` (create or replace by code), `deleteHierarchy({ modelCode, code }) → Result<null>`; both write a security-log entry with action `hierarchy`. `hierarchiesUsing(models: CatalogModel[], modelCode: string, entityCode: string, attributeCode: string): string[]` (in hierarchy.ts or catalog.ts) for the retire guard.
- Migration 17: `mdm.Hierarchy` (id uniqueidentifier default NEWSEQUENTIALID() PK, modelId FK → mdm.Model, code nvarchar(64), name nvarchar(200), description nvarchar(1000) NULL, definition nvarchar(max), updatedBy nvarchar(254), updatedAt datetime2(3) default SYSUTCDATETIME(), UNIQUE (modelId, code)); `mdm.HierarchyRelease` (modelCode nvarchar(64), hierarchyCode nvarchar(64), number int, publishedBy nvarchar(254), publishedAt datetime2(3), nodeCount int, note nvarchar(500) NULL — same note length as `mdm.Release`, UNIQUE (modelCode, hierarchyCode, number)); outbox kind CHECK re-created with `'hierarchy.published'` (and `OutboxKind` in shared); `CK_SecurityLog_action` re-created with `'hierarchy'`.

- [ ] **Step 1: Write failing int tests:** model admin saves Product→Category, lists it in `getCatalog`, replaces it, deletes it; a steward gets Forbidden; bad chain → field errors from `resolveLevels`; code equal to an entity code → `duplicate`; creating an entity with a hierarchy's code → `duplicate`; a hierarchy crossing into a model where the admin has no read → refused; Review Focus 3: retiring `Product.category` while used → refused naming the hierarchy, succeeds after delete; a reader without read on Category does not see the hierarchy in `getCatalog`.
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project int -r packages/tests src/hierarchies.int.test.ts`
- [ ] **Step 3: Implement** migration, Functions, catalog loading/filtering, guards, api.md function-reference rows.
- [ ] **Step 4: Run, expect PASS**; whole int project green.
- [ ] **Step 5: Commit** `feat(hierarchies): store and manage derived hierarchies`

### Task 3: Reading hierarchies (B-24)

**Files:**
- Modify: `app/packages/functions/src/mdm/hierarchy-functions.ts`, both schema maps, `docs/api.md` (section 5 paragraph "Reading a hierarchy" + reference rows)
- Test: `app/packages/tests/src/hierarchies-read.int.test.ts`

**Interfaces:**
- Consumes: `resolveLevels`, `buildTree`, `pageOf` (Task 1); stored definitions (Task 2); `scopeFor`, `scopePredicate`, `fieldPolicy`, `readableIn`, `scopeOf` as `queryMembers` uses them.
- Produces: `loadTree(db, levels: Level[], caller: CallerRoles | null): Promise<Tree>` (`null` = publication: no scope, no masking); Functions `getHierarchyChildren({ modelCode, hierarchyCode, parent: HierarchyParent, pageSize, after? }) → { nodes: HierarchyNode[]; nextCursor: string | null }` and `readHierarchy({ modelCode, hierarchyCode, pageSize, after? }) → { rows: HierarchyRow[]; nextCursor: string | null }`. Loader selects only `code, name, <up>, <self>, scope columns` per level, `status <> 'retired'`.

- [ ] **Step 1: Write failing int tests** over Region→Country→Customer and a recursive Category(parent)←Product:
  - top nodes, children, `(none)`, `hasChildren`; full read equals the tree;
  - Review Focus 1: a steward scoped to some countries sees customers of hidden countries under `(none)`; with field access hiding `Customer.country`, all customers under `(none)`; `JSON.stringify` of every response contains no hidden country code;
  - Review Focus 2: categories in a loop (SQL fixture) under `(none)` once each;
  - Review Focus 5: 1,200 products under one category, paged 500 → 1,200 distinct codes;
  - retired members absent; a reader without read on one level → "Hierarchy not found", same as an unknown code.
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project int -r packages/tests src/hierarchies-read.int.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(hierarchies): read hierarchies through the API`

### Task 4: Publication and configuration packages

**Files:**
- Modify: `hierarchy-functions.ts` (`publishHierarchy`, `listHierarchyReleases`), `publication-functions.ts` (clash check also against `mdm.HierarchyRelease`), `app/packages/ops/src/config.ts` (`ConfigModel.hierarchies?`), `app/packages/ops/src/runner.ts` (export reads `getCatalog().models[].hierarchies`, apply via `saveHierarchy`), both schema maps, `docs/api.md`
- Test: `app/packages/tests/src/hierarchies-publish.int.test.ts`, `config-plan.test.ts`, `config.int.test.ts`

**Interfaces:**
- Consumes: `loadTree(db, levels, null)` (Task 3).
- Produces: `publishHierarchy({ modelCode, hierarchyCode, note? }) → Result<HierarchyReleaseDto>`; `listHierarchyReleases({ modelCode, hierarchyCode }) → HierarchyReleaseDto[]`; `HierarchyReleaseDto { modelCode; hierarchyCode; number; publishedBy; publishedAt: string; nodeCount; note: string | null }`. Table `publicationTableName(model, hierarchyCode)` with columns `releaseNumber int, publishedAt datetime2(3), level int, modelCode nvarchar(64), entityCode nvarchar(64), code nvarchar(100), name nvarchar(200) NULL, parentLevel int NULL, parentCode nvarchar(100) NULL`, PK (releaseNumber, level, code). Package: `ConfigModel.hierarchies?: { code; name; description; leaf; steps }[]`, plan step `saveHierarchy`, notes for target-only ones, conflict when a level's model/attribute exists in neither package nor target.

- [ ] **Step 1: Write failing tests:** int — publish twice → releases 1 and 2 with all nodes, retired members absent, loop members with null parent; a sensitive step attribute → refused naming it; a non-admin → Forbidden; an entity publish whose table name equals an existing hierarchy table → `conflict` and the reverse; one `hierarchy.published` outbox row per publish. Unit — `planConfig` adds/replaces/notes hierarchies and reports the missing-model conflict; a package without `hierarchies` plans as before. Int — config export/import round-trips a hierarchy.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** (one transaction per publish, numbering lock as `publishEntity` does).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(hierarchies): publish hierarchies; promote them in packages`

### Task 5: MDS migration

**Files:**
- Modify: `app/packages/ops/src/mds.ts` (`MdsConversion.hierarchies`, self-references, report), `app/packages/ops/src/runner.ts` (`migrateMds`: two-pass load for self-referencing entities, then `saveHierarchy`), `docs/mds-migration.md`
- Test: `app/packages/tests/src/mds.test.ts`, `app/packages/tests/src/mds.int.test.ts`

**Interfaces:**
- Consumes: `saveHierarchy` (Task 2), package `hierarchies` (Task 4).
- Produces: `MdsConversion.hierarchies: { code; name; description: null; leaf; steps }[]` (also written into the converted config package's model); self-referencing domain attributes become reference attributes on their own entity; entity order ignores self-references (other cycles still error).

- [ ] **Step 1: Write failing tests:** unit — ProductNW converts "by Categories" to leaf Product, steps `[category attribute code]`, renamed code in the report, and the report has no "derived hierarchies … E10" line; inline XML with Employee.Manager (self DBA) and a recursive derived hierarchy converts to steps `[manager]` with no cycle error; inline cases for a many-to-many level and a hidden level breaking the chain → skipped and reported; `AnchorNullRecursions` false → reported. Int — Review Focus 4: inline package where employee E1's manager is E9 (later in the file) migrates with all members active and E1.manager = E9; the hierarchy reads with E9 above E1.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement**; pass 1 imports self-referencing entities without the self attribute, pass 2 updates it (import with only code + that value).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(mds): migrate derived hierarchies and self-references`

### Task 6: Frontend

**Files:**
- Create: `app/packages/frontend/src/mdm/Hierarchies.tsx` (Designer section, pattern `BusinessRules.tsx`), `HierarchyView.tsx` (tree), specs for both
- Modify: `CatalogDesigner.tsx` (section per model), `route.ts` (`{ view: 'hierarchy'; model; hierarchy }`, `#/m/<model>/h/<code>`), `AppShell.tsx` (model navigation lists hierarchies), `import/export.ts` (masked → `(hidden)`; hierarchy columns `Level, Entity, Code, Name, Parent level, Parent code`), `import/ExportButton.tsx` (accepts a hierarchy source), `lib/mdm.ts`, `CHANGELOG.md` (2.0.0 unreleased: E10 entry)
- Test: the specs above, `route.spec.ts`, `import/export.spec.ts`

**Interfaces:**
- Consumes: Functions from Tasks 2–4; `ModelDto.hierarchies`.

- [ ] **Step 1: Write failing specs:** Hierarchies — pick leaf entity, then each step from the reference attributes of the current top entity (only those), preview line `Product → Category → Category (recursive)`, sends exactly `{ modelCode, code, name, description, leaf, steps }`, shows field errors, delete asks for confirmation; publish button with releases list. HierarchyView — loads top nodes, expanding calls `getHierarchyChildren` with the node as parent, Review Focus 5: "Show more" passes `nextCursor` and appends; `(none)` shown only when returned; clicking a node routes to that member (its model and entity); export downloads from `readHierarchy` pages. export.ts — a masked value exports as `(hidden)`. Route round-trip for the hierarchy view. vitest-axe passes on both components.
- [ ] **Step 2: Run, expect FAIL:** `npm test`
- [ ] **Step 3: Implement** with the existing UI kit and DESIGN.md; tree uses `role="tree"`/`treeitem` with arrow-key navigation; no new dependencies.
- [ ] **Step 4: Run, expect PASS**, plus `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(ui): derived hierarchies in the Designer and a tree view`
