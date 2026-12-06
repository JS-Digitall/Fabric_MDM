# Phase 2 — Security: design

Date: 2026-12-06. Status: draft for approval. Requirements: B-15, B-19..B-23 (see `2026-12-06-fabric-mdm-design.md`).
Builds on: phase 1 (`plans/2026-12-06-phase1-metadata-members.md`), the Title Block design system (`DESIGN.md`).

## Intent

MDM holds data some people must not see (salaries, bank details) or must not change (fields owned by another system). Phase 1 already enforces roles, entity reach and row scope on the server, but roles can only be granted from a CLI, and every field is visible to everyone who can see a row. Phase 2 makes security **complete and self-service**: administrators grant and audit access in the app, sensitive fields are hidden unless explicitly granted, and business areas manage their own people.

Exit criterion (roadmap): automated tests prove each role, entity, attribute and row-scope rule server-side.

## Goals

1. **Field access (B-22).** Per attribute and role: `none | read | write`. Enforced in every read and write path.
2. **Sensitive fields are hidden by default** (user decision). `isSensitive = 1` → no role reads it until granted. Administrators included: configuring security does not imply reading salaries.
3. **Delegated administration** (user decision). Global administrators manage everything; model administrators manage access inside their own model only.
4. **Security change log.** Every grant, change and revoke of an assignment or field rule is logged with before/after, who and when.
5. **Security screen, organised by model/entity** (user decision, layout B). Answers "who can touch this data?" completely.
6. **"My access"** popover for every user.
7. **Owners (B-15)** shown and edited on models and entities. Contact list only; grants nothing.
8. **Least privilege.** `mdm_app` loses `db_owner`; it gets only the grants the app needs.
9. **B-19 SSO** stays as is: host-verified email claim (Fabric SSO deployed, simulated users locally). Phase 2 adds tests that a missing claim is refused everywhere; deployed proof is phase 5.

## Non-goals

- Approval workflow, requestor/approver behaviour (phase 3). Those roles stay read-only, but field rules apply to them.
- Group-based assignments (Entra groups). Assignments are per email.
- Menus (`⋯`), comboboxes with typeahead, a headless UI library.
- Two separate SQL logins for DDL and DML (see Constraints).
- Masking in SQL Server (Dynamic Data Masking).

## Anti-goals (fail even if it works)

- Any check that only the UI makes. The UI only mirrors what the server returns.
- A hidden value reachable another way: history, filter, sort, `in` lists, error messages, reference validation, or the row a save returns.
- A model administrator able to widen their own reach (global grant, another model).
- A model or the whole app left with no administrator.

## Constraints

- **One app identity deployed.** Functions reach SQL under the single app identity (phase 0, S1b), so a DDL/DML login split exists only locally and would test something production doesn't have. Least privilege = exact grants on one principal, plus the in-code admin guard on schema-changing Functions, which tests prove.
- `@role` data policies can't express any of this (phase 0, S1); all enforcement is in Functions.
- Contracts are hand-written in `@rayfin-app/shared` (`MdmFunctionsSchema`); the drift test must stay green.
- No external CDNs; no new runtime dependency in the frontend.
- Fixed member columns (`code`, `name`, `status`, `version`, `modifiedBy`, `modifiedAt`) and scope attributes are always readable by anyone who can see the row; they can't be marked sensitive or restricted (they drive identity, lifecycle and scope).

## Approaches considered

**Server enforcement — one sensible way.** Field rules sit next to role and scope rules in `functions/src/mdm/authz.ts` and produce one "field policy" per caller × entity; the query builder, history read and save path consume it. Rejected: SQL Server Dynamic Data Masking — every request arrives as the one app identity, so the database can't tell users apart, and DDM is bypassable through predicates.

**UI floating layers** (grant dialog, My access popover, row actions):
- **A. Built-in browser features (chosen).** `<dialog>` with `showModal()` (focus trap, Escape, inert background for free) and the Popover API. Row actions are plain Edit / Remove buttons. ~60 lines of kit code, no dependency.
- **B. Headless library (Base UI / Radix).** Tested menus, comboboxes, popovers; costs a dependency, churn and portal/focus friction inside the Fabric iframe. Deferred until phase 3 needs menus.
Picked A: this phase needs one dialog and one popover.

**Admin screen layout:** A by person / **B by model-entity (chosen)**. User picked B in the mockup review: admins start from the data and audit who can reach it.

## Design

### Data

New migration (version 2):

- `mdm.AttributePermission (id, attributeId FK → mdm.Attribute ON DELETE CASCADE, role, access ∈ none|read|write, UNIQUE(attributeId, role))`. Stores **overrides only**.
- `mdm.SecurityLog (id bigint identity, at datetime2 default SYSUTCDATETIME(), byEmail, action ∈ grant|update|revoke|fieldAccess|owners, modelCode NULL, entityCode NULL, [before] nvarchar(max) NULL, [after] nvarchar(max) NULL)` — JSON snapshots.
- `mdm.RoleAssignment`: add `grantedBy nvarchar(254) NULL`, `grantedAt datetime2 NULL` (NULL for CLI/legacy rows).
- `owners` columns on `mdm.Model`/`mdm.Entity` exist; stored as `;`-separated normalized emails, validated on write (max 20).

### Field policy (authz.ts)

Default access when no override exists:

| | administrator | steward | requestor / approver / readonly |
|---|---|---|---|
| normal field | write | write | read |
| sensitive field | none | none | none |

Override replaces the default for that role. `write` is capped by the role: a readonly override of `write` is refused when saved (validation error), since the role can't write members.

**Per-row correctness.** Access combines across a caller's assignments, but assignments carry different scopes. Example: steward on `CostCenter` scope `Region = DE` (Salary: read) plus readonly model-wide (Salary: none). Salary must show for DE rows only. So for each field the policy holds the **scope groups that grant read** (and those that grant write), built with the existing `scopeFor` logic. Reads select `CASE WHEN <read groups predicate> THEN col END` for restricted fields, plus a flag column per such field so a masked value is distinguishable from a real NULL. Fields readable in every group the caller sees the entity through are selected plainly.

### Enforcement points

- **queryMembers / getMember:** masked fields are left out of `values` and listed in a new `MemberRow.masked: string[]`.
- **Filter / sort / `in`:** refused (`forbiddenField`) if the field isn't readable in *all* of the caller's read groups for the entity — a filter on a partly hidden field still leaks by elimination.
- **Saves (create / update):** a given value for a field the caller can't write on that row → `{ok:false, errors:[{field, code:'forbiddenField'}]}`. Fields not given keep stored values (update) or get the default (create). Create where a mandatory field has no default and the caller can't write it → `required` with message naming that someone with access must create it.
- **Returned row after save** goes through the same masking.
- **getMemberHistory:** each entry's `values` JSON is filtered with the policy for that member's current row; hidden fields appear in `masked` with no value. Stored history stays complete.
- **Reference validation errors** never echo hidden values (they echo the given code only, which the caller supplied).
- **getCatalog:** `AttributeDto` gains `isSensitive` and `access: 'none'|'read'|'write'` (best case over the caller's groups, for UI hints only); `EntityDto`/`ModelDto` gain `owners: string[]`; `CatalogDto.caller` gains `assignments` (for My access).

### Delegated administration

Admin reach of a caller = their `administrator` assignments (global ⊇ model ⊇ entity; scopes ignored, as in phase 1). A caller may create, change or revoke an assignment, or a field rule, only if its target (model/entity, `null` = all) lies inside their reach. Consequences:
- Only global admins grant global assignments, including global administrator.
- Model admins may grant `administrator` on their model or its entities.
- **Last-admin guard:** two rules, checked on revoke and on any update that changes role, model or entity of an `administrator` assignment:
  1. The app always keeps at least one global administrator.
  2. A model that has model-level administrators keeps at least one, unless a **global** administrator makes the change. This stops a model admin from removing the last one (themselves included) and silently handing their area back to central IT. A global admin may deliberately remove it. Models are not required to have a model-level admin; `createModel` is unchanged.
- Self-service is allowed and logged (an admin granting themselves Salary read leaves a log entry).

New Functions (contracts in `shared/src/mdm.ts`): `listAccess(modelCode, entityCode|null)`, `grantAccess`, `updateAccess(id, …)`, `revokeAccess(id)`, `getFieldAccess(modelCode, entityCode)`, `setFieldAccess(modelCode, entityCode, attributeCode, role, access|null)` (null = back to default), `getSecurityLog(modelCode|null, cursor)`, `setOwners(modelCode, entityCode|null, owners[])`. `addAttribute`/`updateAttribute` accept `isSensitive`. Each writes `mdm.SecurityLog` in the same transaction. `listAccess` for an entity returns its own assignments plus inherited model-wide and global ones, flagged `inherited`.

Scope values in a grant are validated: each set `scopeN` must be the code of an existing member of the entity's `scopeAttrN` reference entity; for a model-wide grant, the value is accepted as typed (dimensions differ per entity) — see "Left to the builder".

**Scope value lookup.** The dimension entity may sit in another model the admin can't read. A dedicated Function `listScopeValues(modelCode, entityCode, dimension)` returns `code` and `name` only (no attributes, any status except retired) of the dimension entity, to any caller with admin reach on the target entity. Grant-time validation uses the same rule, so it reveals nothing more than the lookup does.

### Least privilege

Local setup (`docs/dev-setup.md` + a script under `app/packages/functions/src/cli/`):
- `mdm_app` drops `db_owner` and gets, at database level, `CREATE SCHEMA` and `CREATE TABLE` only. No server-level rights, no user or role management.
- **Per-model data schemas are owned by `mdm_app`**, as `createEntityTable` creates them at runtime today (`query.ts`). It needs no impersonation or self-grants, and its control is limited to its own data tables.
- **Schema `mdm` stays owned by dbo.** `mdm_app` gets `SELECT, INSERT, UPDATE, DELETE` on the metadata and member-history tables, and only `SELECT, INSERT` on `mdm.SecurityLog`, so the app cannot rewrite or erase the log. It can't alter or drop `mdm` tables.
- Migrations run as an owner login through the CLI, not as `mdm_app`.
- Tests assert, for the app connection: `IS_ROLEMEMBER('db_owner') = 0`, `ALTER` on an `mdm` table fails, and `UPDATE`/`DELETE` on `mdm.SecurityLog` fails.
- Deployed grants are documented for phase 5.

### UI

Kit additions in `frontend/src/ui/`: `dialog.tsx` (`<dialog>` + `showModal`, title, footer actions, returns focus to the opener), `popover.tsx` (Popover API, anchored to its button). Floating layers get the elevation tokens reserved for them in DESIGN.md; DESIGN.md is updated to describe both.

- **Security** item in the navigation rail, shown when the caller has admin reach anywhere.
- **Left:** models → "(whole model)" + entities, limited to the caller's reach; global admins also see "(all models)".
- **Right, tabs:**
  - **Access:** person, role, scope (`Region = DE`), inherited badge with link to its source, granted (who/when). Grant access → dialog (email, role, scope values picked from the reference entity's members, plain `<select>` when ≤ 200 members, else a code field validated on save). Edit / Remove buttons per own row; Remove uses the existing inline confirm.
  - **Field access:** roles × fields table; defaults shown muted, overrides as selects; sensitive badge; "reset to default".
  - **Change log:** newest first, paged.
  - **Owners** in the entity / model header, editable by its admins.
- **Member grid / detail:** masked cells show `••••••` with an accessible label "hidden — no access"; masked columns disable filter and sort; detail form shows the field read-only with the same marker. Fields with `access = read` render read-only.
- **Attribute form:** "Sensitive" checkbox with one line of help ("hidden from everyone until granted in Security").
- **My access:** button in the top bar opening a popover listing the caller's assignments.

### Testing

- Unit (`tests/src/authz.test.ts`): field policy defaults, overrides, write cap, combination across groups, delegation reach, last-admin guard.
- Integration against local SQL, one test per rule: each role × read/write; entity reach; row scope; field none/read/write; sensitive default; per-row mixed scope (the DE example); filter/sort refusal; history masking; save refusal; returned-row masking; model admin can't grant global or other model; last admin; log entries written; missing email claim refused by every Function; app login is not `db_owner`.
- Frontend specs for dialog, popover, masked cell, Security screen tabs; axe checks as in phase 1.

## Left to the builder

- SQL shape of the per-field read predicate and flag columns, provided the per-row rule holds and filters stay parameterized.
- Paging size of the change log; whether `listAccess` pages (expect < 500 rows per entity).
- Scope-value validation for model-wide grants (accept as typed vs check against any entity using that dimension).
- Exact split of tasks and the order migrations, Functions and UI land in.

## Builder's calls (made in this doc, not decided by the user)

- Overrides-only storage with role defaults (table above).
- Per-row field access instead of union across assignments.
- Filter/sort on a field only when readable in all groups.
- Fixed columns and scope attributes can't be restricted.
- Grants carry `grantedBy/grantedAt`; owners stored `;`-separated.
- Owners are contacts only; My access in the top bar.
- Last-admin rule 2: a model that has model admins keeps one unless a global admin removes it.
- Data schemas owned by `mdm_app`; `mdm` owned by dbo; the security log is append-only for the app.
- Scope lookup shows code and name of a dimension entity to admins of the target, even across models.
