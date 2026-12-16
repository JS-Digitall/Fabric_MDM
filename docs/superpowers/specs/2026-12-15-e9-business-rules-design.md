# E9: Business rules (design)

Date: 2026-12-15. Second epic of 2.0 "MDS parity" ([roadmap](2026-12-14-roadmap-design.md), section 5). Decisions marked **(PO)** were made by the human product owner; everything else is a call open to correction.

## 1. Intent

An MDS team relies on business rules: conditional checks, defaults and derived values, and a "validation failed" worklist of members that still need fixing. E9 gives Fabric MDM the same, so a migrated model behaves the same after the move. E13b (migrating MDS rules) translates into what E9 stores, so the rule model follows MDS's own shape: condition, then-actions, else-actions.

## 2. Goals, non-goals, anti-goals

**Goals**
- Model administrators define rules per entity in the Designer: an optional condition, then-actions and else-actions.
- Actions: validations (required, not valid, compare, length, pattern), defaults, derived values.
- Each validation rule is an **error** (refuses the save) or a **warning** (saves, and the member keeps the issue).
- Members carry their warnings: the grid shows and filters them, member detail lists them, publication carries a validation status.
- "Validate all" re-runs the rules over every existing member of an entity and refreshes the stored issues.
- Rules travel in the configuration package.

**Non-goals (this epic)**
- Migrating MDS rules (E13b).
- A formula language; rules on other entities' values (lookups through references); rules that start workflows or send mail (MDS "external actions").
- Rules on status changes: a status-only change does not run rules (see 5, "When rules run").
- Validation history: past issues are not kept; the history keeps values as today.

**Anti-goals**
- Any save path that skips rules (form, grid, import, API, change requests, rollback, migration).
- Admin input that runs as code or SQL.
- An issue message that reveals a value the reader may not see.

## 3. Decisions

**(PO), 2026-12-15**
1. **Each rule decides** whether a failed validation refuses the save (error) or saves with a warning.
2. **Issues are stored** on the member: status plus list, kept current on every save and by "validate all".
3. **Structured rules** (approach A): JSON from a fixed list of comparisons and actions, evaluated by one TypeScript evaluator.

## 4. Approaches

| | How | Trade-off |
|---|---|---|
| **A (chosen, PO)** | Structured JSON rules, one TS evaluator; "validate all" in resumable batches | Maps 1:1 to MDS's rule model; nothing admin-typed runs as code; only listed comparisons exist (same limit as MDS) |
| B | Formula language | Flexible; a parser, typo errors and a language for admins; MDS rules still need translating |
| C | Rules compiled to SQL | Fast set-based "validate all"; dynamic SQL from admin input, or two evaluators that can disagree |

## 5. Design

### Rule model

Stored per entity in `mdm.BusinessRule` (id, entityId, name unique per entity, description, `enabled`, `priority` int, `definition` JSON, updatedBy, updatedAt), like `mdm.DuplicateRule`.

```ts
interface RuleDefinition {
  when: Condition | null;            // null = always
  then: Action[];                    // at least one
  else: Action[];                    // may be empty
  severity: 'error' | 'warning';     // applies to the rule's validation actions
  message?: string;                  // optional admin text, shown instead of the generated one; no placeholders for values
}
type Operand = { field: string } | { value: string | number | boolean | null };
type Condition =
  | { all: Condition[] } | { any: Condition[] } | { not: Condition }
  | { field: string; op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le'; to: Operand }
  | { field: string; op: 'between'; from: Operand; to: Operand }
  | { field: string; op: 'blank' | 'notBlank' }
  | { field: string; op: 'contains' | 'startsWith' | 'endsWith'; to: Operand }
  | { field: string; op: 'matches'; pattern: string };
type Action =
  | { kind: 'required'; field: string }
  | { kind: 'invalid'; field: string }                       // MDS "is not valid"
  | { kind: 'compare'; field: string; op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le'; to: Operand }
  | { kind: 'length'; field: string; min?: number; max?: number }
  | { kind: 'pattern'; field: string; pattern: string }
  | { kind: 'default'; field: string; to: Operand }          // only when the field is empty
  | { kind: 'derive'; field: string; parts: Operand[] }      // one part = copy; several = text joined with no separator
```

- `field` is an attribute code, `code` or `name`. Comparisons use the attribute's type (numbers as numbers, dates as dates). Text comparisons are **case-insensitive**, like MDS and the database's default collation.
- `matches` and `pattern` are JavaScript regular expressions, at most 200 characters, checked to compile when the rule is saved. Shortcut: admin-authored regexes are trusted and not checked for catastrophic backtracking; upgrade to a linear-time engine if non-admins ever author rules.
- Saving a rule checks every field exists, is not retired, and fits the operation (no `gt` on bool, `derive` and `default` targets not `code`, derived/default values coerce to the target type). Errors come back as field errors like every other save.

### Evaluation

One pure function `evaluateRules(rules, row) → { row, errors, warnings }` in `functions/src/mdm/rules.ts`, called from `checkCreate` and `checkUpdate` on the full next row (values after the normal type checks, before references, scope and field access are checked).

Order, per save:
1. Enabled rules in `priority` order (then name). For each: evaluate `when` on the current row; apply `then` or `else`.
2. `default` and `derive` change the row as they go, so later rules see the result. One pass; no fixpoint.
3. Validation actions are collected; a rule's failures are errors or warnings by its `severity`.
4. Derived and default values are coerced to the target attribute's type; a value that does not fit is an error naming the rule.

- Errors refuse the save with field errors (code `rule`, `template` + `params` as the 1.2 message codes; params name fields and the rule, never values). A failure on a field the caller may not read is masked like a stored issue: field `null`, message "A rule refused this change on a field you can't see", no rule name (rule names are admin text and may describe the hidden value).
- `default` fills a field that is empty in the next row, on create and on update alike, as MDS does: a user who clears a field that has a default gets the default back. To allow an empty value, give the default rule a condition.
- Warnings are stored on the member (below) and returned with the saved member so the UI can show them at once.
- A derived or default value is written even when the user may not write that field: the rule, set up by an administrator, writes it. Field access is still checked for the fields the user sent.

### When rules run

- Every create and every update of name or values, on every path: form, grid, import (preview shows warnings per row and errors as row errors), API, change request submit and approve (approve re-runs on the current row), rollback, MDS migration.
- Not on status-only changes, so a member that breaks a new error rule can still be retired or blocked.
- Updates to a member that already breaks an error rule are refused until the edit fixes it; the error says which rule.

### Stored issues

- Every entity table gets two columns: `validationStatus` nvarchar(20) NOT NULL DEFAULT `'notValidated'` (`valid`, `warnings`, `notValidated`) and `validationIssues` nvarchar(4000) NULL (JSON list of `{ ruleId, ruleName, field, template, params }`). A migration adds them to existing entity tables; `createEntityTable` creates them. Existing members start `notValidated`.
- Every successful save writes both. History rows do not carry them.
- An issue on a field the reader may not see is shown as "An issue on a field you can't see", with no field name (the masking rule from phase 2).
- When rules of an entity change (save, enable, disable, delete), stored statuses are out of date: the entity gets `rulesChangedAt`, and the grid and Designer show "Rules changed since the last validate all" until a run finishes after it.

### Validate all

- `validateMembers({ modelCode, entityCode, after? })` (model administrator): evaluates rules over members in code order, 500 per batch, writing status and issues only, and stops before the Function time limit returning `{ checked, warnings, errors, nextCursor }`. The Designer's "Validate all" button calls it until `nextCursor` is null, with progress. Errors found here (members breaking error rules) are stored as issues too, with status `warnings`; they are not refused, since nothing is being saved.
- It changes no values: derived and default actions are evaluated but not written (a derived value that differs is reported as an issue "would change"). Writing derived values to existing members is a normal bulk edit or a re-import.
- It writes no member history and no outbox events (status columns only), and one security-log entry per run.

### UI

- **Designer:** a "Business rules" section per entity, next to duplicate rules: list (name, severity, enabled, priority), a form built from dropdowns: condition rows (field, comparison, value or field; all/any), then-actions, else-actions, severity, optional message. "Validate all" with progress and the "rules changed" notice.
- **Grid:** a status column (badge: warnings count) and a filter "Has warnings"; save errors from rules show like other field errors.
- **Member detail:** an "Issues" list with rule name and message.
- **Import preview:** warnings shown per row; error-rule failures are row errors.

### Publication and promotion

- Release tables get `validationStatus` (the existing add-missing-columns step widens them). Issues are not published.
- The configuration package gets `businessRules` per entity (name, description, enabled, priority, definition). Optional, so packages without it still import; version stays 1. The plan reports added and changed rules; a rule naming an attribute retired in the target is a conflict, like duplicate rules.
- Retiring an attribute is refused while an enabled rule uses it; the error names the rules.

### API

`listBusinessRules`, `saveBusinessRule`, `deleteBusinessRule`, `validateMembers`; member reads include `validationStatus` and (masked) `validationIssues`; `queryMembers` filters on `validationStatus`. Documented in docs/api.md.

### Tests

- Unit: the evaluator (each operator and action, priority order, derive chains, else branch, type coercion, case-insensitivity, masking of issue fields), rule-definition validation.
- Integration: every save path runs rules (create, update, grid batch, import preview and commit, API, change request submit and approve, rollback); error refuses, warning saves and stores; status-only change ignores rules; validate all across more than one batch; retire refused while a rule uses the attribute; config export/import round-trips rules; publication carries the status.
- Frontend: Designer rule form round-trip, grid filter, detail issues list.

## 6. Calls made after the builder check (open to correction)

- Save-time rule errors are masked for fields the caller may not read, with no rule name. A condition on a hidden field can still be probed one bit at a time by trying values; that is accepted, as it needs write access to the entity.
- Defaults re-fill a cleared field (MDS behaviour). The import's "no change" detection compares the stored row with the row **after** rules ran, so a default or derived value never makes an unchanged row look changed.
- `validationIssues` over 4000 characters keeps the first issues that fit and adds `{ "truncated": n }`; the status stays correct.

## 7. Left to the builder

- Exact generated message templates per action.
- The Designer form's layout within the existing Title Block system.
- Whether `validateMembers` batch size needs tuning (start at 500).
