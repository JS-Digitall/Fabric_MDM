# E9 Business Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Model administrators define structured business rules per entity; every save runs them (errors refuse, warnings save and are stored on the member); "validate all" refreshes stored issues; rules show in the Designer, grid, detail, publication and configuration packages.

**Architecture:** One pure evaluator (`functions/src/mdm/rules.ts`) over JSON rule definitions stored in `mdm.BusinessRule`. `checkCreate`/`checkUpdate` (member-core.ts) call it on the full next row, so every save path (form, grid, import, API, change requests, rollback, migration) is covered at one point; `insertMember`/`writeUpdate` store `validationStatus` and `validationIssues` on the entity row. `validateMembers` re-evaluates in resumable 500-row batches.

**Tech Stack:** TypeScript (ESM), mssql, Rayfin Functions, React 19 + AG Grid (frontend), vitest (`app/packages/tests` unit/int, frontend `npm test`).

**Spec:** [docs/superpowers/specs/2026-12-15-e9-business-rules-design.md](../specs/2026-12-15-e9-business-rules-design.md)

## Global Constraints

- Rule definition shape, operators and actions exactly as spec section 5 "Rule model". `field` is an attribute code, `code` or `name`. Text comparisons case-insensitive.
- Regex (`matches`, `pattern`): at most 200 characters, must compile at save time; carries the comment `// shortcut: admin-authored regexes are trusted, not checked for catastrophic backtracking; upgrade to a linear-time engine if non-admins ever author rules`.
- Order per save: enabled rules by `priority` then name; `default` fills a field empty in the next row (create and update alike); `default`/`derive` change the row as they go; one pass.
- Errors: `FieldError` code `rule`, with `template` + `params`; params name fields and rule, never values. Failure on a field the caller may not read: field `null`, message `A rule refused this change on a field you can't see`, no rule name. Stored issue on an unreadable field: shown as `An issue on a field you can't see`, field and rule name removed.
- Stored per member: `validationStatus` nvarchar(20) NOT NULL DEFAULT `'notValidated'` (`valid` | `warnings` | `notValidated`), `validationIssues` nvarchar(4000) NULL; over 4000 chars keep the first issues that fit plus `{ "truncated": n }`. History rows do not carry them.
- Status-only changes do not run rules. Derived/default values are written regardless of the user's write access to that field.
- `validateMembers`: model administrator; 500 rows per batch; stops before the Function time limit; writes status and issues only (no values, no history, no outbox), one security-log entry per run; differing derived values are issues ("would change"), not writes.
- Functions must not import runtime values from `@rayfin-app/shared` (types only). Repo is LF; never rewrite unrelated lines. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Commands from `app/`: unit `npx vitest run --project unit -r packages/tests <file>`; int (rayfin-local + local SQL running, nothing else on the DB concurrently) `npx vitest run --project int -r packages/tests <file>`; frontend `npm test`; `npm run typecheck`.

## Review Focus

1. **A derived value that does not fit its target** (joined text longer than the attribute's length, text into a number): the save is refused naming the rule, nothing truncated. Test in Task 1 (evaluator) and Task 3 (save).
2. **A grid "Save all" or import where one row breaks an error rule**: the other rows save, that row shows the rule error. Test in Task 3.
3. **A disabled rule**: ignored by saves and by validate all. Tests in Tasks 3 and 4.
4. **Validate all on an entity with no rules**: every member becomes `valid`, no error. Test in Task 4.
5. **A rule changed while validate all is running**: the "rules changed" notice stays after the run, because the change is newer than the run's start. Test in Task 4.

---

### Task 1: Rule types and the evaluator

**Files:**
- Modify: `app/packages/shared/src/mdm.ts` (types only), `app/packages/functions/src/mdm/errors.ts` or wherever `FieldError['code']` is defined (add `'rule'`)
- Create: `app/packages/functions/src/mdm/rules.ts`
- Test: `app/packages/tests/src/rules.test.ts`

**Interfaces:**
- Produces (shared, types): `Operand`, `Condition`, `RuleAction` (the spec's `Action`), `RuleDefinition`, `BusinessRuleDto { id: string; name: string; description: string | null; enabled: boolean; priority: number; definition: RuleDefinition; updatedBy: string; updatedAt: string }`, `ValidationStatus = 'valid' | 'warnings' | 'notValidated'`, `ValidationIssue { ruleId: string | null; ruleName: string | null; field: string | null; template: string; params: Record<string, string> }`.
- Produces (rules.ts):
  - `type RuleRow = { code: string; name: string | null; values: Record<string, unknown> }`
  - `evaluateRules(rules: BusinessRuleDto[], row: RuleRow, attrs: AttributeDto[], mode: 'save' | 'audit'): { row: RuleRow; errors: ValidationIssue[]; warnings: ValidationIssue[] }` — `audit` evaluates defaults/derives without changing `row`; a differing result is a warning-or-error issue (by severity) with template `{field} would change to the rule's value`.
  - `checkDefinition(def: unknown, attrs: AttributeDto[]): FieldError[]` — shape, fields exist and not retired, operator fits type, regex ≤ 200 and compiles, `then` non-empty, `derive`/`default` target not `code`, literal operands coerce to the target type (use `coerce` from validate.ts).
  - `maskIssues(issues: ValidationIssue[], readable: (field: string) => boolean): ValidationIssue[]`
  - `issuesJson(issues: ValidationIssue[]): string | null` (null when empty; 4000-char cap with `{ "truncated": n }`) and `statusOf(warnings: ValidationIssue[]): ValidationStatus`.
  - `rulesUsing(rules: BusinessRuleDto[], attributeCode: string): string[]` (enabled rule names referencing the attribute anywhere).

- [ ] **Step 1: Write the failing unit tests** in `rules.test.ts` with a small attribute list (text `first` len 20, text `last` len 20, text `title` len 10, text `full` len 30, int `qty`, decimal `price` 10/2, date `since`, bool `vip`, text `country` len 2):
  - each comparison op on its type (`eq` text is case-insensitive: `'de'` eq `'DE'`; `gt` on int/decimal/date numeric/chronological; `between` inclusive; `blank`/`notBlank` treat `''` and null as blank; `contains`/`startsWith`/`endsWith` case-insensitive; `matches` regex); `all`/`any`/`not` nesting;
  - each action: `required`, `invalid`, `compare`, `length` (min/max), `pattern`, `default` (fills empty, leaves filled, fills a field cleared on update), `derive` (one part copies; several join with no separator: title `Mr`, first `Ann`, last `Lee` → full `MrAnnLee`; literal parts allowed);
  - `else` runs when `when` is false; `when: null` always runs `then`;
  - priority order then name; a derive in priority 1 is seen by a validation in priority 2;
  - severity: error rule → `errors`, warning rule → `warnings`; disabled rule ignored;
  - a rule with `message: 'Ask finance'` → its issues have `template: 'Ask finance'` and empty `params`; without `message` the generated template names the field (`{field} is required` and similar);
  - Review Focus 1: derive into `title` (len 10) producing 12 chars → an error naming the rule, `row.values.title` unchanged; derive text `'abc'` into `qty` → error;
  - `audit` mode: a derive whose result differs → issue with template `{field} would change to the rule's value`, `row` unchanged;
  - `checkDefinition`: unknown field, retired field, `gt` on bool, regex of 201 chars, regex `(` (does not compile), empty `then`, `derive` into `code` → each a `FieldError`; a valid definition → `[]`;
  - `maskIssues`: an issue on unreadable `salary` → `{ field: null, ruleName: null, ruleId: null, template: "An issue on a field you can't see" }`;
  - `issuesJson`: 200 long issues → string ≤ 4000 chars ending with a `{"truncated":n}` element, n > 0; `[]` → null.
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project unit -r packages/tests src/rules.test.ts`
- [ ] **Step 3: Implement** the types and `rules.ts` (pure; no SQL). Values compare after `coerce` to the field's type; `code`/`name` are text.
- [ ] **Step 4: Run, expect PASS**, plus `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(rules): business rule model and evaluator`

### Task 2: Storage and rule management

**Files:**
- Modify: `app/packages/functions/src/migrations/index.ts` (version 16), `app/packages/functions/src/query.ts` (`createEntityTable`, `SYSTEM_FIELDS` untouched — the two new columns are not system fields of members' editable set), `app/packages/functions/src/mdm/catalog.ts` (load rules into `EntityMeta.rules: BusinessRuleDto[]`, `rulesChangedAt: string | null`), `app/packages/functions/src/mdm/catalog-functions.ts` (retire refused while rules use the attribute)
- Create: `app/packages/functions/src/mdm/rule-functions.ts` (Functions)
- Modify: both Functions schema maps (`functions/src/types.ts` and `MdmFunctionsSchema` in shared), as `saveDuplicateRule` is
- Modify: `docs/api.md`
- Test: `app/packages/tests/src/rules.int.test.ts`

**Interfaces:**
- Consumes: `checkDefinition`, `rulesUsing`, `BusinessRuleDto` (Task 1).
- Produces: Functions `listBusinessRules(EntityRef) → Result<BusinessRuleDto[]>`, `saveBusinessRule(EntityRef & { id?: string; name; description?; enabled; priority; definition }) → Result<BusinessRuleDto>`, `deleteBusinessRule(EntityRef & { id }) → Result<null>`; all `context(..., 'admin')`; each save/delete sets `mdm.Entity.rulesChangedAt = SYSUTCDATETIME()` and writes a security-log entry with action `businessRule`. `EntityMeta.rules` holds enabled and disabled rules.
- Migration v16: `mdm.BusinessRule` (id uniqueidentifier default NEWSEQUENTIALID() PK, entityId FK, name nvarchar(200), description nvarchar(1000) NULL, enabled bit, priority int, definition nvarchar(max), updatedBy nvarchar(254), updatedAt datetime2(3) default SYSUTCDATETIME(), unique (entityId, name), index on entityId); `mdm.Entity` adds `rulesChangedAt datetime2(3) NULL` and `rulesValidatedAt datetime2(3) NULL`; every existing entity table gets the two validation columns (dynamic SQL over `mdm.Entity`/`mdm.Model`, skipping tables that already have them); `CK_SecurityLog_action` re-created with `'businessRule'` and `'validate'` added.

- [ ] **Step 1: Write failing int tests:** save/list/update/delete a rule as model admin; a steward gets Forbidden; invalid definition → field errors from `checkDefinition`; duplicate name → `duplicate`; save sets `rulesChangedAt`; retiring an attribute used by an enabled rule → refused with the rule's name in the message, retiring it after disabling the rule succeeds; a new entity's table and an entity created before v16 both have `validationStatus` defaulting to `notValidated`.
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project int -r packages/tests src/rules.int.test.ts`
- [ ] **Step 3: Implement** migration, Functions, meta loading, retire check, api.md section "Business rules".
- [ ] **Step 4: Run, expect PASS**; the whole int project stays green (migration runs on the wiped DB in `setup.ts`).
- [ ] **Step 5: Commit** `feat(rules): store and manage business rules`

### Task 3: Rules in every save

**Files:**
- Modify: `app/packages/functions/src/mdm/member-core.ts` (`checkCreate`, `checkUpdate`, `insertMember`, `writeUpdate`, `toMember`, read queries), `app/packages/functions/src/mdm/import-functions.ts` (preview warnings; no-change comparison after rules), `app/packages/functions/src/mdm/member-functions.ts` (`queryMembers` filter), `app/packages/shared/src/mdm.ts` (`MemberRow.validationStatus`, `MemberRow.validationIssues`; `ImportPreviewRow` gets `warnings?: ValidationIssue[]`; `queryMembers` filter field `validationStatus`)
- Modify: `docs/api.md`
- Test: `app/packages/tests/src/rules-save.int.test.ts`

**Interfaces:**
- Consumes: `evaluateRules(…, 'save')`, `maskIssues`, `issuesJson`, `statusOf` (Task 1); `EntityMeta.rules` (Task 2).
- Produces: `Checked`/`CheckedCreate` carry `warnings: ValidationIssue[]`; `MemberRow.validationStatus: ValidationStatus`, `MemberRow.validationIssues: ValidationIssue[]` (masked for the reader); errors refuse with `Refusal` of `FieldError` code `rule`.

- [ ] **Step 1: Write failing int tests** on an entity with: warning rule "Name required" (`required name`), error rule "DE needs VAT" (`when country eq DE then required vat`), derive rule "Full name" (`full = first + ' ' + last` via a literal part), default rule (`default country 'DE'`), and a disabled error rule `required first`:
  - create without name → saved, `validationStatus 'warnings'`, one issue `Name required`; the returned member carries it;
  - create with country DE and no vat → refused, error code `rule`; with vat → saved `valid`, `full` derived;
  - create with no country → country `DE` (default) and therefore refused for missing vat;
  - update clearing country → default refills it;
  - update fixing the warning → `valid`, issues empty;
  - status-only change (`setStatus`) on a member that breaks the error rule (inserted via SQL fixture) succeeds;
  - Review Focus 2: grid batch / `importMembers` of three rows, one breaking the error rule → two saved, one row error `rule`; import preview shows `warnings` for a row missing name and an error row for the VAT case;
  - re-import of an unchanged row whose stored `full` was derived → preview `unchanged`;
  - change request submit on an approval entity breaking the error rule → refused; approve re-runs rules on the current row;
  - rollback to a version that breaks the error rule → refused naming the rule;
  - masking: a reader without read access to `vat` sees the warning on `vat` as `An issue on a field you can't see`; a writer without read on `vat` saving a DE row gets `A rule refused this change on a field you can't see` with field `null`;
  - Review Focus 1: derive overflow → refused naming the rule;
  - Review Focus 3: the disabled rule never fires;
  - `queryMembers` with filter `validationStatus = 'warnings'` returns only those.
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project int -r packages/tests src/rules-save.int.test.ts`
- [ ] **Step 3: Implement.** Evaluate after `validateValues`/before references in both checks, on the full next row; errors → `Refusal` (masked by the caller's field read access); `insertMember`/`writeUpdate` write `validationStatus` = `statusOf(warnings)` and `validationIssues` = `issuesJson(warnings)`; reads parse and mask. Status-only changes (`statusChange`) skip evaluation and keep the stored status/issues. Import compares stored vs post-rule row.
- [ ] **Step 4: Run, expect PASS**; whole `unit` + `int` projects green.
- [ ] **Step 5: Commit** `feat(rules): every save runs business rules`

### Task 4: Validate all

**Files:**
- Modify: `app/packages/functions/src/mdm/rule-functions.ts`, both schema maps, `docs/api.md`
- Test: `app/packages/tests/src/rules-validate.int.test.ts`

**Interfaces:**
- Consumes: `evaluateRules(…, 'audit')`, `issuesJson`, `maskIssues` (Task 1); columns (Task 2).
- Produces: `validateMembers(EntityRef & { after?: string; startedAt?: string }) → Result<{ checked: number; warnings: number; errors: number; nextCursor: string | null; startedAt: string }>` — model admin; code order; 500 per batch; loops batches until done or 30 s before the Function time limit, then returns `nextCursor`. The first call (no `after`) records `startedAt` and writes one security-log entry (`validate`); the call that finishes sets `mdm.Entity.rulesValidatedAt = startedAt`. Error-rule failures are stored as issues with status `warnings`. The catalog's entity DTO exposes `rulesChangedAt` and `rulesValidatedAt` to admins; "rules changed" means `rulesChangedAt > rulesValidatedAt` (or validated null with rules present).

- [ ] **Step 1: Write failing int tests:** 1,200 members (bulk SQL fixture) with one warning rule failing for every third → loop calls until `nextCursor` null; totals `checked 1200`, `warnings 400`; statuses stored; no history rows and no outbox events added; one security-log `validate` entry; a member breaking an error rule ends `warnings` with the issue; a derive whose value differs → issue "would change", value unchanged; Review Focus 3: disabled rule ignored; Review Focus 4: entity with no rules → all `valid`; Review Focus 5: save a rule between the first and second call → after finishing, `rulesChangedAt > rulesValidatedAt`.
- [ ] **Step 2: Run, expect FAIL:** `npx vitest run --project int -r packages/tests src/rules-validate.int.test.ts`
- [ ] **Step 3: Implement** with a single UPDATE per batch row set (parameterized), inside its own transaction per batch.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(rules): validate all members`

### Task 5: Publication and configuration promotion

**Files:**
- Modify: `app/packages/functions/src/mdm/publication-functions.ts` / `publication.ts` (release table column `validationStatus`), `app/packages/ops/src/config.ts` (`ConfigEntity.businessRules?: { name; description; enabled; priority; definition }[]`, export, plan, conflicts), `app/packages/ops/src/runner.ts` (read rules on export, apply via `saveBusinessRule`)
- Test: `app/packages/tests/src/config-plan.test.ts`, `app/packages/tests/src/config.int.test.ts`, `app/packages/tests/src/publication.int.test.ts`

**Interfaces:**
- Consumes: rule Functions (Task 2).
- Produces: package field `businessRules` (optional; version stays 1); plan steps `saveBusinessRule` for added/changed rules (matched by name), notes for rules only in the target (kept); a rule naming an attribute retired in the target is a conflict like duplicate rules.

- [ ] **Step 1: Write failing tests:** unit — `planConfig` adds a rule, updates a changed one, notes a target-only one, reports a conflict for a retired attribute; a package without `businessRules` plans as before. Int — export then import into a fresh model round-trips rules; publishing a release includes `validationStatus` per member, and an existing release table gains the column.
- [ ] **Step 2: Run, expect FAIL** (`config-plan.test.ts` unit; `config.int.test.ts`, `publication.int.test.ts` int).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(rules): publish validation status; promote rules`

### Task 6: Frontend

**Files:**
- Create: `app/packages/frontend/src/mdm/BusinessRules.tsx`, `BusinessRules.spec.tsx` (pattern: `DuplicateRules.tsx`)
- Modify: `CatalogDesigner.tsx` (section "Business rules" next to duplicate rules; "Validate all" with progress; notice `Rules changed since the last validate all`), `MemberList.tsx` (status column with warnings-count badge; filter "Has warnings"), `MemberDetail.tsx` ("Issues" list: rule name and message), the import preview under `mdm/import/` (warnings per row), `lib/mdm.ts` (client calls)
- Modify: `CHANGELOG.md` (2.0.0 unreleased: E9 entry), `docs/operations.md` or user docs if they list Designer sections
- Test: the specs named above

**Interfaces:**
- Consumes: Functions and DTOs from Tasks 2–4 (`listBusinessRules`, `saveBusinessRule`, `deleteBusinessRule`, `validateMembers`, `MemberRow.validationStatus/validationIssues`, `ImportPreviewRow.warnings`, entity `rulesChangedAt`/`rulesValidatedAt`).

- [ ] **Step 1: Write failing specs:** BusinessRules — builds a rule from dropdowns (condition row field/op/value, all/any, then and else actions, severity, message) and sends exactly the `RuleDefinition` JSON; shows field errors from save; lists rules with severity and enabled; Validate all calls `validateMembers` until `nextCursor` is null and shows progress `checked of total`; notice shown when `rulesChangedAt > rulesValidatedAt`. MemberList — badge with issue count on `warnings` rows; "Has warnings" filter sends `validationStatus = 'warnings'`. MemberDetail — issues list; masked issue text shown as given. Import preview — warnings listed per row. Accessibility: vitest-axe passes on BusinessRules.
- [ ] **Step 2: Run, expect FAIL:** `npm test`
- [ ] **Step 3: Implement** with the existing UI kit and Title Block design system (DESIGN.md); no new dependencies.
- [ ] **Step 4: Run, expect PASS**, plus `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(ui): business rules in the Designer, grid and detail`
