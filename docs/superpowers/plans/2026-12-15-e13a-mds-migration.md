# E13a MDS Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run ops -- mds migrate --pkg <file> [--apply]` moves an MDS model deployment package (structure and leaf members) into Fabric MDM through the normal Functions, and reports everything it did not migrate.

**Architecture:** A pure converter (`ops/src/mds.ts`) turns package XML into the existing `ConfigPackage` plus members per entity, an import order and a report. The runner applies the config with the existing `importConfig`, then imports members per entity with the existing preview + commit loop (renamed `importRows`), sending `status: 'active'`. Two Functions changes make that possible: a relaxed member-code rule and an optional `status` on import rows that create a member.

**Tech Stack:** TypeScript (ESM), Node ≥ 22.13, `fast-xml-parser` (new, ops only), vitest (`app/packages/tests`, projects `unit` and `int`), mssql, Rayfin SDK 2.1.0.

**Spec:** [docs/superpowers/specs/2026-12-15-e13a-mds-migration-design.md](../specs/2026-12-15-e13a-mds-migration-design.md)

## Global Constraints

- Member code rule, everywhere: 1 to 100 characters, no control characters, no leading or trailing whitespace. Error message: `Up to 100 characters, without control characters or spaces at either end`.
- Import row `status` applies on create only; allowed values `draft` and `active`; on an approval entity it is a row error.
- Member codes are never changed by the migration. Model, entity and attribute codes: chars outside `[A-Za-z0-9_]` → `_`, leading digit → prefix `x`, max 64, clash → `_2`, `_3`…; every change is reported.
- MDS Number(d) → `decimal` precision 38 scale d. Text(n) → `text` length n, or null when n > 4000. DateTime → `date`; value `YYYY-MM-DDT00:00:00(.0*)` → `YYYY-MM-DD`, any other time → conversion error.
- Entities are `editMode: 'direct'`, `isReference` true when a domain attribute points at them, `mandatory: false`, `isSensitive: false`, no field access or duplicate rules.
- Not migrated, reported with epic: business rules (E13b), derived hierarchies (E10), explicit hierarchies, collections, consolidated members, attribute groups (unscheduled E10b), file attributes, subscription views, security (none).
- Without `--apply` nothing is written. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Run commands from `app/`. Unit: `npx vitest run --project unit -r packages/tests <file>`. Integration needs rayfin-local + local SQL (docs/dev-setup.md): `npx vitest run --project int -r packages/tests <file>`.

## Review Focus

1. **A member name longer than 200 characters** (MDS allows 250): the preview refuses that row; the run stops at that entity with the member's code in the error, nothing half-written in it. Test in Task 4.
2. **A Number value with more decimals than its scale** (packages carry doubles such as `7.5` in a scale-0 attribute): refused by the preview with the code named, never rounded. Test in Task 4.
3. **A domain value pointing at a member that is not in the package**: refused by the preview's reference check, run stops naming the member. Test in Task 4.
4. **A package that is not an MDS package** (other XML, empty file, a config JSON): one clear error, no stack trace, nothing written. Test in Task 3.
5. **An existing model with the same code on the target**: the config plan reports the differences like any config import, and members are matched by code (update, not duplicate). Covered by the re-run test in Task 4.

---

### Task 1: Relax the member-code rule

**Files:**
- Modify: `app/packages/functions/src/mdm/validate.ts`, `app/packages/functions/src/mdm/member-core.ts:22,238`
- Modify: `app/packages/shared/src/mdm.ts`, `app/packages/functions/src/query.ts:32,49`
- Test: `app/packages/tests/src/validate.test.ts`, `app/packages/tests/src/query.test.ts`

**Interfaces:**
- Produces: `memberCodeError(code: unknown): FieldError | null` in `validate.ts`; `RESERVED_SCHEMAS: readonly string[]` and `RESERVED_ATTRIBUTE_CODES: readonly string[]` (lower case) in `shared/src/mdm.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// validate.test.ts
test.each(['-1', 'N/A', 'A B', 'Ä-01', 'x'.repeat(100)])('member code %s is allowed', (c) => expect(memberCodeError(c)).toBeNull());
test.each(['', ' A', 'A ', 'A\tB', 'x'.repeat(101), 42, null])('member code %s is refused', (c) =>
  expect(memberCodeError(c)).toMatchObject({ field: 'code', code: 'invalid' }));
// query.test.ts
test('shared reserved attribute codes cover every system field', () =>
  expect(SYSTEM_FIELDS.every((f) => RESERVED_ATTRIBUTE_CODES.includes(f.code.toLowerCase()))).toBe(true));
```

- [ ] **Step 2: Run, expect FAIL** (`memberCodeError` / shared export not defined): `npx vitest run --project unit -r packages/tests src/validate.test.ts src/query.test.ts`
- [ ] **Step 3: Implement.** `memberCodeError` with `/^\S(?:[^\p{Cc}]{0,98}\S)?$/u` plus a `\p{Cc}` check (whitespace at either end and control characters refused), message from Global Constraints. `checkCreate` uses it. Move the two reserved lists into shared as arrays; `query.ts` builds its `Set`s from them (behaviour unchanged).
- [ ] **Step 4: Run the unit tests, expect PASS**, then `npx vitest run --project int -r packages/tests src/members.int.test.ts` stays green (a test that asserted the old message gets the new one).
- [ ] **Step 5: Update `docs/api.md`** wherever the member-code rule is stated (`grep -rn "starting with a letter" docs app/packages/frontend/src`).
- [ ] **Step 6: Commit** `feat(members): member codes keep any printable form up to 100 characters`

### Task 2: Optional status on import rows

**Files:**
- Modify: `app/packages/shared/src/mdm.ts:182` (`ImportRow`), `app/packages/functions/src/mdm/member-core.ts` (`CheckedCreate`, `checkCreate`, `insertMember`), `app/packages/functions/src/mdm/import-functions.ts` (preview + commit)
- Test: `app/packages/tests/src/import.int.test.ts`

**Interfaces:**
- Produces: `ImportRow { code; name?; version?; values; status?: 'draft' | 'active' }` (so `ImportCommitRow` has it too). `checkCreate(tx, c, input: { code; name?; values?; status? }, rights)` returns `CheckedCreate & { status: 'draft' | 'active' }`; `insertMember` writes it.

- [ ] **Step 1: Write the failing integration tests** in `import.int.test.ts`, on a direct entity and an approval entity from the file's existing fixtures:
  - `import row with status active creates an active member`: preview row has `action: 'create'` and a change `{ field: 'status', from: null, to: 'active' }`; after `importMembers`, `getMember` returns `status: 'active'`; history version 1 has `status: 'active'`.
  - `status on an existing member is ignored`: retire nothing, set member to `inactive` via `setStatus`, import the same code with `status: 'active'` and a changed value → value updated, status still `inactive`.
  - `status outside draft/active is a row error`: `status: 'retired'` → row `ok: false`, error `{ field: 'status' }`.
  - `status on an approval entity is a row error` with `{ field: 'status' }`.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project int -r packages/tests src/import.int.test.ts`
- [ ] **Step 3: Implement.** Validate `status` in the import row checks next to `blankErrors` (value set, approval entity). Creates pass it to `checkCreate`; `insertMember` adds `[status]` to the INSERT (default `'draft'`). Updates ignore it. Preview adds the status change on creates only.
- [ ] **Step 4: Run, expect PASS**, and the whole `int` project stays green.
- [ ] **Step 5: `docs/api.md`**: document `status` on import rows (create only, `draft`/`active`, direct entities).
- [ ] **Step 6: Commit** `feat(import): rows may create members as active`

### Task 3: Pure converter

**Files:**
- Create: `app/packages/ops/src/mds.ts`
- Modify: `app/packages/ops/package.json` (dependency `fast-xml-parser`, latest 5.x; `npm install -w @rayfin-app/ops fast-xml-parser`)
- Test: `app/packages/tests/src/mds.test.ts`

**Interfaces:**
- Consumes: `ConfigPackage`, `ConfigMember`, `FORMAT`, `VERSION` from `ops/src/config.ts`; `RESERVED_SCHEMAS`, `RESERVED_ATTRIBUTE_CODES` from shared (Task 1).
- Produces:

```ts
export interface MdsIssue { entity?: string; member?: string; message: string }
export interface MdsReportItem { kind: 'notMigrated' | 'renamed'; object: string; detail: string; count?: number; epic?: string }
export interface MdsConversion {
  config: ConfigPackage;                       // exactly one model
  members: Record<string, ConfigMember[]>;     // by entity code; values without empties
  order: string[];                             // entity codes, referenced first
  report: MdsReportItem[];
  errors: MdsIssue[];                          // non-empty blocks --apply
  versionName: string | null;
}
export function convertPackage(xml: string, o?: { modelCode?: string; now?: Date }): MdsConversion;
```

- [ ] **Step 1: Write the failing tests** (`mds.test.ts`, reading `../../../../samples/mds/northwind/*.pkg` relative to the test file):
  - ProductNW: entities `Category`, `Product`; `order` is `['Category', 'Product']`; `Category.isReference` true; Product has an attribute with `dataType: 'reference'`, `reference: { modelCode: 'ProductNW', entityCode: 'Category' }`; member counts sum to 87; a member coded `-1` exists in both; report has `{ kind: 'notMigrated', object: 'business rules', count: 2, epic: 'E13b' }` and `{ object: 'derived hierarchies', count: 1, epic: 'E10' }`; `errors` empty.
  - CustomerNW 92 members, a member coded `N/A`; EmployeeNW 10; Holidays 349 with `Date` values like `2013-01-01` and `WorkDayHours` as `decimal` scale from the package. All four: `errors` empty, no `Code`/`Name` attributes in `config` (they become member code and name).
  - Inline XML cases (minimal package built in the test): attribute named `Unit Price` → code `Unit_Price`, reported `renamed`; attribute named `Status` → `Status_2`, reported; a DateTime `2013-01-01T10:30:00` → error naming entity and member; two entities pointing at each other → error mentioning a cycle; model named `dbo` without `modelCode` → error; with `{ modelCode: 'NW' }` → model code `NW`; Text 5000 → `length: null`; a File attribute → `notMigrated`.
  - `'<foo/>'`, `''` and `'{"format":"fabric-mdm-config"}'` → `convertPackage` throws `Error` with message starting `Not an MDS model package`.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project unit -r packages/tests src/mds.test.ts`
- [ ] **Step 3: Implement `convertPackage`.** `XMLParser` with `removeNSPrefix: true`, `ignoreAttributes: false`, `isArray` for every repeating element (`Entity`, `MetadataAttribute`, `Member`, `Attribute`, `BusinessRule`, `DerivedHierarchy`, …) and `parseTagValue: false` so codes like `-1` and `007` stay strings. Read from `Package.metadata.Models…` (entities, attributes: `AttributeType`, `DataType`, `DataTypeInformation`, `DomainEntityId.Name`, `IsCode`, `IsName`, `DisplayWidth`, `SortOrder`, `Identifier.MemberType` — only `Leaf` attributes) and `Package.masterData.EntityMembers` (leaf `Member`: `MemberId.Code`, `MemberId.Name`, `Attributes.Attribute[]` with `Value`, domain values via `Value.Code`). Count the not-migrated objects from `businessRuleSet`, derived/explicit hierarchies, collections, attribute groups, consolidated members, `exportViews`. Topological sort over domain references.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(ops): convert MDS model packages`

### Task 4: `mds migrate` command

**Files:**
- Modify: `app/packages/ops/src/runner.ts` (rename `importReferenceData` → `importRows`, add `migrateMds`), `app/packages/ops/src/cli.ts`
- Create: `docs/mds-migration.md`
- Modify: `README.md` (link), `CHANGELOG.md` (`## 2.0.0 (unreleased)` entry for E13a and both Functions changes)
- Test: `app/packages/tests/src/mds.int.test.ts`

**Interfaces:**
- Consumes: `convertPackage` (Task 3), `importConfig(fns, pkg, opts)` (existing), `ImportRow.status` (Task 2).
- Produces: `importRows(fns, modelCode, entityCode, rows: ImportRow[], log): Promise<number>` (old body; throws on the first invalid row with entity and member code in the message); `migrateMds(fns: Fns, conv: MdsConversion, o: { apply: boolean; log: Log }): Promise<{ members: number }>`.

- [ ] **Step 1: Write the failing integration tests** (`mds.int.test.ts`, admin client as in `config.int.test.ts`):
  - `ProductNW migrates`: `migrateMds(admin, convertPackage(ProductNW), { apply: true })` → `queryMembers` on Category and Product return all their members, all `active`; a Product pointing at Category `-1` has `values.Category === '-1'`.
  - `a second run writes nothing`: returns `{ members: 0 }`; history of one Product still has one version.
  - `without apply nothing is written`: on a fresh model code (`{ modelCode: 'NW_DRY' }`) the catalog has no `NW_DRY` afterwards.
  - Review Focus 1–3, each on a fresh conversion with its own `modelCode`, mutating `conv.members` before the run: ProductNW with a Product name of 201 chars; Holidays with `WorkDayHours: '7.5'` (scale 0); ProductNW with a Product's `Category: 'nope'` → `migrateMds` rejects with a message containing that member's code.
  - `conversion errors block apply`: a conversion with one error → rejects with `Conversion has errors`, nothing written.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project int -r packages/tests src/mds.int.test.ts`
- [ ] **Step 3: Implement `migrateMds`.** Print the report and errors; on errors with `apply` throw `Conversion has errors`. Call `importConfig(fns, conv.config, { apply, allowConflicts: false, withReferenceData: false, log })`; without `apply` log member counts per entity and stop. With `apply`, for each entity in `order`, `importRows` with `status: 'active'` on every row. CLI: `mds migrate --pkg <file> [--apply] [--model-code <code>] [--report <file>]` (add `pkg`, `model-code`, `report` options and the USAGE line); `--report` writes `{ report, errors, versionName }` as JSON.
- [ ] **Step 4: Run, expect PASS**; `config.int.test.ts` still green after the rename.
- [ ] **Step 5: Manual check** against rayfin-local: `npm run ops -- mds migrate --pkg ../samples/mds/northwind/Holidays.pkg` prints plan and report; `--apply` then succeeds for all four packages.
- [ ] **Step 6: Docs.** `docs/mds-migration.md`: exporting a package from MDS (`MDSModelDeploy createpackage -package <file> -model <name> -version <name> -service <svc> -includedata`), the command, the mapping table and the not-migrated list (from the spec), re-runs. Link from README; CHANGELOG entry.
- [ ] **Step 7: Commit** `feat(ops): mds migrate applies MDS packages through the normal import`
