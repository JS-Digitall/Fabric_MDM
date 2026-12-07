# Phase 2 — Security Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Field-level access with sensitive-by-default masking, delegated self-service role administration with an append-only change log, owners, and a least-privilege app login — all enforced in Functions and proven by tests.

**Architecture:** Pure rules live in `functions/src/mdm/authz.ts` (field policy, admin reach). Member Functions mask each returned row in TypeScript using the row's own scope and refuse filters/sorts/writes the policy forbids. A new `security-functions.ts` module serves the admin screen. The frontend adds a `<dialog>`/Popover-API kit pair and a Security screen organised by model/entity.

**Tech Stack:** TypeScript, Rayfin Functions (`@microsoft/fabric-user-data-functions`), `mssql` on local SQL Server 2022, Vitest, React 19 + Tailwind v4 + AG Grid Community, Testing Library + axe.

**Spec:** `docs/superpowers/specs/2026-12-06-phase2-security-design.md` (read it first; this plan does not repeat its reasoning).

## Global Constraints

- Every check is server-side; the UI only mirrors what Functions return.
- No new frontend runtime dependency; no external CDN.
- Every Function takes exactly one parameter named `input`; contracts are hand-written in `shared/src/mdm.ts`; `contract.test.ts` lists every Function name. No Function name may match `/delete|remove|purge/i`.
- Field access values: `none | read | write`. Defaults: normal field → administrator `write`, steward `write`, requestor/approver/readonly `read`; sensitive field → `none` for every role. Only overrides are stored.
- A `write` override for requestor, approver or readonly is refused (`invalid`).
- Fixed columns (`code`, `name`, `status`, `version`, `modifiedBy`, `modifiedAt`) and scope attributes are always readable to anyone who sees the row; they can't be marked sensitive or given a field rule.
- Last-admin rules: (1) at least one global administrator always remains; (2) a model that has model-level administrators keeps at least one unless the caller is a global administrator.
- Owners: `;`-separated normalized emails, max 20, contacts only.
- Security log is append-only for the app login (`SELECT, INSERT` only).
- Emails are stored `trim().toLowerCase()`.
- UI copy for a masked value: `••••••` with accessible label `hidden — no access`. Sensitive checkbox help: `Hidden from everyone until granted in Security.`
- Follow `DESIGN.md` (Title Block) for every new screen; floating layers use the elevation reserved for them there.

## Review Focus

1. **Two assignments, different scopes and roles** (steward `Region = EMEA` with Salary `read`, readonly model-wide with Salary `none`): Salary visible on EMEA rows only, in grid, detail and history. → Task 3 test `per-row field access follows the scope that grants it`.
2. **Filters that leak by elimination** — `isNull`, `in`, `eq`, sort, and the cursor on a hidden or partly hidden field must be refused, not silently ignored. → Task 3 test `filter, isNull, in and sort on a hidden field are refused`.
3. **A save from someone who can't see a field must not wipe it** — the form omits masked fields; a client that sends them anyway is refused. → Task 3 tests `update keeps hidden values` and `writing a hidden field is refused`.
4. **Marking a field sensitive after data exists** hides it immediately, including old history entries. → Task 4 test `marking an attribute sensitive hides existing values and history`.
5. **Messy grant input** — `" Anna@Contoso.com "`, a duplicate grant, an unknown scope code, a retired scope member. → Task 5 test `grant normalizes email and refuses duplicates and bad scope values`.

---

### Task 1: Least-privilege login, owner connection, migration 2

**Files:**
- Modify: `app/packages/functions/src/migrations/index.ts` (append version 2)
- Create: `app/packages/functions/src/app-grants.ts`
- Modify: `app/packages/functions/src/cli/migrate.ts`
- Modify: `app/packages/functions/src/query.ts:243-250` (`createEntityTable`)
- Modify: `app/packages/tests/src/sql.ts`, `app/packages/tests/src/setup.ts`, `app/packages/tests/src/db.ts` (`grant` gains `grantedBy`)
- Modify: `app/package.json` (`db:migrate` passes `--app-user`), `docs/dev-setup.md`
- Test: `app/packages/tests/src/privilege.int.test.ts`

**Interfaces:**
- Produces: tables `mdm.AttributePermission(id uniqueidentifier PK default NEWSEQUENTIALID(), attributeId uniqueidentifier NOT NULL FK mdm.Attribute(id) ON DELETE CASCADE, role nvarchar(20) CHECK in five roles, access nvarchar(5) CHECK in ('none','read','write'), UNIQUE(attributeId, role))`; `mdm.SecurityLog(id bigint identity PK, at datetime2(3) default SYSUTCDATETIME(), byEmail nvarchar(254) NOT NULL, action nvarchar(12) CHECK in ('grant','update','revoke','fieldAccess','owners'), modelCode nvarchar(64) NULL, entityCode nvarchar(64) NULL, [before] nvarchar(max) NULL, [after] nvarchar(max) NULL)`, index on `(modelCode, id DESC)`; `mdm.RoleAssignment` + `grantedBy nvarchar(254) NULL`, `grantedAt datetime2(3) NULL`.
- Produces: `applyAppGrants(db: sql.ConnectionPool, appUser: string): Promise<void>` — idempotent; drops `db_owner` membership; grants `CREATE SCHEMA`, `CREATE TABLE`; `SELECT, INSERT, UPDATE, DELETE` on every `mdm` table except `SecurityLog`; `SELECT, INSERT` on `mdm.SecurityLog`; `ALTER, CONTROL` on each existing data schema owned by the app user (no-op if already owner).
- Produces: env `MDM_SQL_ADMIN_CONNECTION` (owner login, tests + CLI only); `MDM_SQL_CONNECTION` stays the app login. Tests: `sqlAdmin()` uses the admin string; new `sqlApp(): Promise<sql.ConnectionPool>` uses the app string.
- CLI: `migrate.js [--app-user <name>] [--grant ...]` — connects with `MDM_SQL_ADMIN_CONNECTION ?? MDM_SQL_CONNECTION`, migrates, then `applyAppGrants` when `--app-user` is given.

- [ ] **Step 1: Ask the user first** — needs sysadmin on their machine: create login `mdm_owner` with a generated password, user in `mdm_dev` as `db_owner`; add `MDM_SQL_ADMIN_CONNECTION=...User Id=mdm_owner...` to `app/packages/tests/.env.local`. Command to give them (`sqlcmd -S localhost -E -d mdm_dev -Q "..."`). Expected: `sqlcmd -S localhost,1433 -U mdm_owner -P *** -d mdm_dev -Q "select IS_ROLEMEMBER('db_owner')"` returns 1.
- [ ] **Step 2: Write failing test `privilege.int.test.ts`**

```ts
test('the app login is not db_owner', async () => {
  const r = await (await sqlApp()).request().query(`SELECT IS_ROLEMEMBER('db_owner') AS o`);
  expect(r.recordset[0].o).toBe(0);
});
test('the app login cannot alter mdm tables', async () => {
  await expect((await sqlApp()).request().batch(`ALTER TABLE mdm.Model ADD x int NULL`)).rejects.toThrow(/permission/i);
});
test('the security log is append-only for the app login', async () => {
  const app = await sqlApp();
  await app.request().query(`INSERT INTO mdm.SecurityLog (byEmail, action) VALUES ('t@example.com', 'grant')`);
  await expect(app.request().query(`UPDATE mdm.SecurityLog SET byEmail = 'x'`)).rejects.toThrow(/permission/i);
  await expect(app.request().query(`DELETE FROM mdm.SecurityLog`)).rejects.toThrow(/permission/i);
});
test('model schemas created through Functions are owned by the app user', async () => {
  // create a model via an admin client, then:
  const r = await (await sqlAdmin()).request().input('s', m)
    .query(`SELECT USER_NAME(principal_id) AS owner FROM sys.schemas WHERE name = @s`);
  expect(r.recordset[0].owner).toBe(APP_USER); // parsed from MDM_SQL_CONNECTION's User Id
});
```

- [ ] **Step 3: Run** `npm run test:int -- privilege` → FAIL (db_owner = 1).
- [ ] **Step 4: Implement** migration 2, `applyAppGrants`, CLI flag, `sqlApp`/`sqlAdmin` split; `setup.ts` calls `applyAppGrants(admin, APP_USER)` after `migrate`. `createEntityTable` creates the schema with `AUTHORIZATION` = `USER_NAME()` of the executing app user (build the name with `QUOTENAME` server-side; no string from input). Update `docs/dev-setup.md`: owner login, the two env vars, `npm run db:migrate` now passes `--app-user mdm_app`.
- [ ] **Step 5: Run** `npm run test:int` → all phase 1 integration tests and the 4 new ones PASS. `npm run typecheck` clean.
- [ ] **Step 6: Commit** `feat(security): least-privilege app login and security tables`

---

### Task 2: Contracts and the pure field policy

**Files:**
- Modify: `app/packages/shared/src/mdm.ts`
- Modify: `app/packages/functions/src/mdm/authz.ts`
- Test: `app/packages/tests/src/authz.test.ts` (extend), `app/packages/tests/src/contract.test.ts` (names list)

**Interfaces — produces (shared):**
```ts
export type FieldAccess = 'none' | 'read' | 'write';
// AttributeDto gains: isSensitive: boolean; access: FieldAccess (best case for the caller; UI hint only);
//   filterable: boolean (readable in every group the caller sees the entity through)
// EntityDto and ModelDto gain: owners: string[]
// CatalogDto.caller gains: assignments: AccessGrant[]
// MemberRow and HistoryEntry gain: masked: string[]   (attribute codes left out of `values`)
// FieldError['code'] gains: 'forbiddenField' | 'lastAdmin'
export interface AccessGrant {
  id: string; userEmail: string; role: Role; modelCode: string | null; entityCode: string | null;
  scopes: [string | null, string | null, string | null]; grantedBy: string | null; grantedAt: string | null;
  inherited: boolean; // true when listed under an entity but granted on its model or globally
}
export interface FieldRule { attributeCode: string; role: Role; access: FieldAccess; isDefault: boolean }
export interface SecurityLogEntry {
  id: number; at: string; byEmail: string; action: 'grant' | 'update' | 'revoke' | 'fieldAccess' | 'owners';
  modelCode: string | null; entityCode: string | null; before: unknown; after: unknown;
}
export interface GrantInput { userEmail: string; role: Role; modelCode: string | null; entityCode: string | null; scopes: [string | null, string | null, string | null] }
```
`MdmFunctionsSchema` additions (each `{ input: { input: X }; output: Y }`):
| name | input | output |
|---|---|---|
| `listAccess` | `{ modelCode: string \| null; entityCode: string \| null }` | `AccessGrant[]` |
| `grantAccess` | `GrantInput` | `Result<AccessGrant>` |
| `updateAccess` | `GrantInput & { id: string }` | `Result<AccessGrant>` |
| `revokeAccess` | `{ id: string }` | `Result<null>` |
| `listScopeValues` | `EntityRef & { dimension: 1 \| 2 \| 3 }` | `{ code: string; name: string \| null }[]` |
| `getFieldAccess` | `EntityRef` | `FieldRule[]` |
| `setFieldAccess` | `EntityRef & { attributeCode: string; role: Role; access: FieldAccess \| null }` | `Result<FieldRule>` |
| `getSecurityLog` | `{ modelCode: string \| null; after?: number }` | `{ entries: SecurityLogEntry[]; next: number \| null }` |
| `setOwners` | `{ modelCode: string; entityCode: string \| null; owners: string[] }` | `Result<string[]>` |
`addAttribute.attribute` accepts `isSensitive?: boolean`; `updateAttribute` accepts `isSensitive?: boolean`.

**Interfaces — produces (authz.ts):**
```ts
export interface AttributeRule { attributeCode: string; role: Role; access: FieldAccess }
export interface FieldPolicy {
  read: Map<string, ScopeGroup[]>;   // attribute code → groups in which the caller may read it ([] = never)
  write: Map<string, ScopeGroup[]>;  // attribute code → groups in which the caller may write it
  readEverywhere: Set<string>;       // readable in every group the caller reads the entity through → filterable/sortable
}
export function defaultAccess(role: Role, isSensitive: boolean): FieldAccess;
export function fieldPolicy(c: CallerRoles, meta: Pick<EntityMeta, 'modelCode' | 'code' | 'scopeAttrs' | 'attributes'>, rules: AttributeRule[]): FieldPolicy;
export function readableIn(policy: FieldPolicy, rowScope: (string | null)[]): Set<string>;   // codes readable on a row with that scope
export function writableIn(policy: FieldPolicy, rowScope: (string | null)[]): Set<string>;
export function bestAccess(policy: FieldPolicy, code: string): FieldAccess;                // for AttributeDto.access
export interface AdminReach { global: boolean; models: Set<string>; entities: Set<string> } // lower-cased; entities as `model.entity`
export function adminReach(c: CallerRoles): AdminReach;
export function canManage(r: AdminReach, modelCode: string | null, entityCode: string | null): boolean;
```
`fieldPolicy` iterates the caller's assignments matching `read` on the entity (as `scopeFor` does), builds each assignment's group (dropping undefined dimensions), and adds the group to `read[code]` when the role's access (override else default) ≥ `read`, to `write[code]` when it is `write` and the role is in the `write` grant set. Scope attributes always get every group in `read`. A row scope matches a group when every key in the group equals the row's value (case-insensitive, as `inScope` in member-functions does — move `inScope` into authz.ts and export it).

- [ ] **Step 1: Write failing unit tests** in `authz.test.ts`:
  - `defaults`: `defaultAccess('steward', false) === 'write'`, `defaultAccess('readonly', false) === 'read'`, `defaultAccess('administrator', true) === 'none'`.
  - `override replaces default`: readonly + rule `{salary, readonly, read}` on a sensitive field → `read.get('salary')` has one group.
  - `write needs a write role`: rule `{salary, readonly, write}` → `write.get('salary')` is `[]`.
  - `mixed scopes`: steward scope1 `EMEA` (salary read) + readonly model-wide (salary none) → `readableIn(p, ['EMEA',null,null]).has('salary')`, `!readableIn(p, ['APAC',null,null]).has('salary')`, `!p.readEverywhere.has('salary')`, `p.readEverywhere.has('region')` (scope attr).
  - `admin reach`: global admin manages `(null,null)`; model admin on `crm` manages `('crm', null)` and `('crm','Customer')`, not `(null,null)`, not `('hr', null)`; entity admin on `crm.Customer` manages only `('crm','Customer')`.
  - Contract list in `contract.test.ts` gains the nine new names.
- [ ] **Step 2: Run** `npm run -w @rayfin-app/tests test -- --project unit` → FAIL.
- [ ] **Step 3: Implement** types and functions above. `EntityMeta`/`loadEntity` (`catalog.ts`) load `isSensitive`; add `loadRules(db, modelCode, entityCode): Promise<AttributeRule[]>` in `catalog.ts`.
- [ ] **Step 4: Run** unit tests → PASS and `npm run typecheck` clean. To keep every commit green, Functions return interim values for the new fields here (`masked: []`, `owners: []`, `assignments: []`, `isSensitive` from the row, `access`/`filterable` from `fieldPolicy`); Tasks 3–4 replace them.
- [ ] **Step 5: Commit** `feat(security): field policy and phase 2 contracts`

---

### Task 3: Enforce field access on member reads and writes

**Files:**
- Modify: `app/packages/functions/src/mdm/member-functions.ts`
- Modify: `app/packages/functions/src/query.ts` (`buildSelect` takes the filterable field list)
- Test: `app/packages/tests/src/fields.int.test.ts` (new)

**Interfaces:**
- Consumes: `fieldPolicy`, `readableIn`, `writableIn`, `inScope`, `loadRules` (Task 2).
- Produces: `context()` returns `{ db, caller, meta, scope, policy }`; `maskMember(meta, policy, row: MemberRow): MemberRow` (drops unreadable attribute values, fills `masked`, sorted by `displayOrder`).

Approach: read full rows as today, then mask each row in TypeScript with the row's own scope (`scopeOf(meta, row.values)`). Filters and `orderBy` may only use fixed columns and `policy.readEverywhere`; anything else throws `Forbidden: field <code>` (same error style as phase 1's unknown field). `search` stays on code/name only. History: filter each entry's `values` with `readableIn` for the member's current row scope. Writes: after `rowScope` is known, every key in `input.values` must be in `writableIn(policy, rowScope)` and, for updates, also in `writableIn(policy, storedRowScope)`; otherwise `Refusal([fe(code,'forbiddenField', '<Name> can't be changed with your access')])`. Create: a mandatory attribute that is not writable, not given and has no default → `fe(code,'required','Only someone with access to <Name> can create this member')`. The row returned after a save goes through `maskMember`.

- [ ] **Step 1: Write failing integration tests** (fixture like `members.int.test.ts`: model with Region reference scope, `Customer` with `salary` decimal sensitive, `note` text; steward EMEA; reader model-wide; a second steward `steward.both@` with steward EMEA **and** readonly model-wide; field rule steward/salary = write, readonly/note = none):
  - `sensitive values are hidden by default` — reader `getMember` → `values.salary` undefined, `masked` contains `salary`; admin also masked.
  - `per-row field access follows the scope that grants it` — `steward.both` sees salary on an EMEA row, masked on an APAC row, in `queryMembers`, `getMember` and `getMemberHistory`.
  - `filter, isNull, in and sort on a hidden field are refused` — reader and `steward.both` with `filters:[{field:'salary',op:'isNull'}]`, `op:'in'`, `op:'gt'`, and `orderBy:[{field:'salary',dir:'asc'}]` each reject with `/Forbidden: field salary/`.
  - `override none hides a normal field` — reader can't see `note`.
  - `writing a hidden field is refused` — reader-turned-steward without salary write: `updateMember` with `values:{salary:'1'}` → `errors` `['salary:forbiddenField']`.
  - `update keeps hidden values` — steward without salary access updates `note`; admin SQL read shows salary unchanged.
  - `create with an unwritable mandatory field` → `['<code>:required']` with the message above.
  - `returned row after save is masked`.
  - `history never shows hidden values` — history entry JSON for reader has no `salary` key, `masked` lists it.
- [ ] **Step 2: Run** `npm run test:int -- fields` → FAIL.
- [ ] **Step 3: Implement** as described. Rebuild functions and restart rayfin-local per `docs/dev-setup.md` before integration runs.
- [ ] **Step 4: Run** `npm run test:int` → all PASS (phase 1 member tests still green).
- [ ] **Step 5: Commit** `feat(security): enforce field access on member reads and writes`

---

### Task 4: Catalog — sensitive flag, access hints, owners, my assignments

**Files:**
- Modify: `app/packages/functions/src/mdm/catalog-functions.ts`, `app/packages/functions/src/mdm/catalog.ts`
- Create: `app/packages/functions/src/mdm/security-log.ts`
- Test: `app/packages/tests/src/catalog.int.test.ts` (extend)

**Interfaces:**
- Produces: `writeLog(tx: sql.Transaction, e: { byEmail: string; action: SecurityLogEntry['action']; modelCode: string | null; entityCode: string | null; before: unknown; after: unknown }): Promise<void>` (JSON-stringifies before/after).
- Produces: `setOwners` Function; `getCatalog` returns `owners`, `isSensitive`, `access`, `caller.assignments` (own assignments, `inherited: false`).
- `addAttribute`/`updateAttribute` accept `isSensitive`; refused with `invalid` on a scope attribute (and `setScopeAttrs` refuses a sensitive attribute). Changing `isSensitive` writes a `fieldAccess` log entry.

- [ ] **Step 1: Write failing tests:**
  - `marking an attribute sensitive hides existing values and history` — create members with `note`, then `updateAttribute({isSensitive:true})`; reader's `getMember` and `getMemberHistory` mask `note`.
  - `a scope attribute cannot be sensitive` → `['isSensitive:invalid']`.
  - `catalog reports access per attribute` — reader: `salary.access === 'none'`, `note.access === 'read'`; steward with write rule: `'write'`.
  - `owners are validated and logged` — `setOwners` with `[' Anna@Contoso.com ', 'bad']` → `['owners:invalid']`; valid list round-trips lower-cased in `getCatalog`; 21 owners → `invalid`; non-admin → rejects `/Forbidden/`; a `SecurityLog` row with action `owners` exists.
  - `catalog lists the caller's own assignments`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run test:int` → PASS.
- [ ] **Step 5: Commit** `feat(security): sensitive attributes, owners and access hints in the catalog`

---

### Task 5: Security Functions — access, delegation, last admin, field rules, log

**Files:**
- Create: `app/packages/functions/src/mdm/security-functions.ts`
- Modify: `app/packages/functions/src/function_app.ts` (import it)
- Modify: `app/packages/functions/src/cli/migrate.ts` (`--grant` sets `grantedBy = 'cli'`)
- Test: `app/packages/tests/src/security.int.test.ts`

**Interfaces:**
- Consumes: `adminReach`, `canManage`, `defaultAccess` (Task 2); `writeLog` (Task 4).
- Produces the nine Functions from Task 2's table (minus `setOwners`, done in Task 4).

Rules:
- Every Function requires `canManage` on its target, else `throw new Error('Forbidden: ...')`. `getSecurityLog(null)` and `listAccess(null,null)` need global reach; model admins pass their model code.
- `listAccess(model, entity)`: assignments on exactly that target, plus (`inherited: true`) those on its model and global ones. `listAccess(model, null)`: model-level + global (inherited). `listAccess(null, null)`: global only.
- `grantAccess`/`updateAccess` validate: email shape (`/^[^@\s]+@[^@\s]+$/`, ≤ 254, normalized); role in the five; model/entity exist; entity requires model; scopes only on an entity target whose `scopeAttrN` is set → value must be a non-retired member code of that reference entity; model-wide scopes accepted as typed (≤ 100 chars); duplicate (same email, role, model, entity, scopes) → `duplicate`. Both target before and after (update) must be in reach.
- Last-admin guard (on revoke, and on update when the old row is `administrator` and role/model/entity changes): rule 1 counts remaining global administrators; rule 2 counts remaining administrators with `modelCode = m AND entityCode IS NULL`, applied when the caller is not global. Failure → `fe(null,'lastAdmin','<which rule> — grant another administrator first')`. Run the count inside the transaction with `UPDLOCK, HOLDLOCK` on the counted rows.
- `listScopeValues`: caller needs reach on the target entity; returns code + name of non-retired members of the entity's `scopeAttrN` reference entity, ordered by code, max 1000.
- `getFieldAccess`: one `FieldRule` per non-scope attribute × role, `isDefault` true when no override. `setFieldAccess(null)` deletes the override; `write` for requestor/approver/readonly → `invalid`; scope attribute → `invalid`.
- Every write logs `before`/`after` in the same transaction via `writeLog`; `grantedBy`/`grantedAt` set on grant and update.

- [ ] **Step 1: Write failing tests** (one `test` each):
  - `global admin grants, updates and revokes; each writes a log entry`.
  - `model admin manages inside their model only` — grant on own model ✓; on other model, global, and `administrator` with `modelCode:null` all reject `/Forbidden/`.
  - `model admin may grant administrator on their model`.
  - `last global administrator cannot be revoked` → `[null:lastAdmin]`.
  - `model admin cannot remove the last model administrator, a global admin can`.
  - `grant normalizes email and refuses duplicates and bad scope values` — `' Anna@Contoso.com '` stored as `anna@contoso.com`; second identical grant → `duplicate`; scope code `NOPE` and retired `OLD` → `scope1:reference`.
  - `listAccess marks inherited grants`.
  - `listScopeValues across models` — model admin of `crm` lists a dimension entity in model `geo` they can't read: returns codes and names only; `getMember` on `geo.Region` still rejects.
  - `field rules: set, reset, refuse write for readonly, refuse scope attribute`.
  - `non-admins get Forbidden on every security Function` (loop over the nine with a steward).
  - `security log pages newest first` — 3 entries, `after` cursor.
  - `a missing email claim is refused` — loop all Functions with a client whose claims lack email, if rayfin-local allows creating one; otherwise unit-test `callerEmail` and note it in the commit.
- [ ] **Step 2: Run** `npm run test:int -- security` → FAIL. **Step 3: Implement.** Update `contract.test.ts` if not done.
- [ ] **Step 4: Run** `npm run test:int` and unit project → PASS.
- [ ] **Step 5: Commit** `feat(security): access administration Functions with delegation and change log`

---

### Task 6: Dialog and popover kit components

**Files:**
- Create: `app/packages/frontend/src/ui/dialog.tsx`, `app/packages/frontend/src/ui/popover.tsx` (+ `.spec.tsx` each)
- Modify: `app/packages/frontend/src/ui/index.ts`, `app/packages/frontend/src/global.css` (floating elevation token if not present), `DESIGN.md` (components section; remove "until phase 2 adds dialogs" wording, keep InlineConfirm for final actions)

**Interfaces:**
```tsx
export function Dialog(props: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer: ReactNode }): JSX.Element;
// renders <dialog aria-labelledby>, calls showModal()/close() on `open` change, onClose on Escape (`cancel` event) and backdrop click; focus returns to the element focused before opening.
export function Popover(props: { trigger: (p: { popoverTarget: string; 'aria-expanded': boolean }) => ReactNode; label: string; children: ReactNode }): JSX.Element;
// uses popover="auto" + popovertarget; anchored below the trigger.
```
- [ ] **Step 1: Failing specs:** Dialog — `open` calls `showModal` (stub `HTMLDialogElement.prototype.showModal/close` in jsdom), title is the accessible name, Escape calls `onClose`, focus returns to opener, axe passes. Popover — trigger has `popovertarget` matching the panel id, panel has `role="dialog"` + label, axe passes.
- [ ] **Step 2: Run** `npm test -- dialog popover` → FAIL. **Step 3: Implement.** **Step 4: Run** `npm test` and `npm run lint` → PASS.
- [ ] **Step 5: Commit** `feat(ui): dialog and popover on native browser features`

---

### Task 7: Masked values, sensitive checkbox, read-only fields, My access

**Files:**
- Modify: `app/packages/frontend/src/mdm/MemberList.tsx`, `MemberDetail.tsx`, `AttributeForm.tsx`, `AppShell.tsx`, `fixtures.ts`, `form.ts` (+ their specs)
- Create: `app/packages/frontend/src/ui/masked-value.tsx` (+ spec), `app/packages/frontend/src/mdm/MyAccess.tsx` (+ spec)

**Interfaces:**
- Consumes: `MemberRow.masked`, `AttributeDto.access`, `AttributeDto.isSensitive`, `CatalogDto.caller.assignments`, `Popover` (Task 6).
- Produces: `MaskedValue()` — renders `••••••` with `aria-label="hidden — no access"`.

Behaviour: grid cell renders `MaskedValue` when the column's code is in `row.masked`; filter and sort are disabled on columns with `filterable === false`. Detail form: masked → read-only `MaskedValue`; `access === 'read'` → read-only field; save payload omits masked and read-only fields (`form.ts`). AttributeForm: "Sensitive" checkbox with help copy from Global Constraints, disabled for scope attributes. AppShell top bar: "My access" button → `MyAccess` popover listing role, where (`Model.Entity` or `All models`), scope.

- [ ] **Step 1: Failing specs:** masked cell shows label; masked column has filter/sort disabled; detail save payload excludes masked and read-only codes; sensitive checkbox sends `isSensitive: true`; My access lists two fixture assignments; axe passes on detail and shell.
- [ ] **Step 2–4:** run `npm test` → FAIL, implement, `npm test && npm run lint && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(ui): masked values, sensitive attributes and My access`

---

### Task 8: Security screen

**Files:**
- Modify: `app/packages/frontend/src/mdm/route.ts` (+ spec), `AppShell.tsx` (rail item)
- Create: `app/packages/frontend/src/mdm/security/SecurityScreen.tsx`, `AccessTab.tsx`, `GrantDialog.tsx`, `FieldAccessTab.tsx`, `ChangeLogTab.tsx`, `OwnersEditor.tsx` (+ specs)

**Interfaces:**
- Route: `{ view: 'security'; model: string | null; entity: string | null }` ↔ `#/security`, `#/security/m/<model>`, `#/security/m/<model>/e/<entity>`.
- Consumes all Task 4/5 Functions through `mdm(name, input)`; `Dialog` (Task 6); existing `InlineConfirm`, `DataTable`/`Field`/`Button`/`TitleBlock`/states from the kit.

Behaviour (spec "UI" section): rail item "Security" shown when any `canAdmin` is true in the catalog or `caller.canCreateModels`. Left tree lists models where `canAdmin`, each with "(whole model)" and its entities; "(all models)" only when `caller.canCreateModels` (global admin). Tabs Access / Field access / Change log (log tab only at model or all-models level and on entities, showing that model's log). Inherited rows show a badge and a link to their source, no Edit/Remove. Grant dialog: email, role select, one scope control per defined `scopeAttrN` (select from `listScopeValues` when ≤ 200 values, else a code field; "All" option = null); server errors map to fields via the existing `FormErrors`. Remove uses `InlineConfirm` ("Remove access?"). Field access: table roles × fields, muted default text, select per cell (`default`, `none`, `read`, `write` — `write` absent for requestor/approver/readonly), sensitive badge. Owners editor in the entity/model header: comma or newline separated input, saved via `setOwners`.

- [ ] **Step 1: Failing specs:** route round-trip for the three hashes; rail item hidden for a steward fixture; inherited row has no Remove button; grant dialog sends normalized `GrantInput` with `scopes:[ 'EMEA', null, null ]`; `lastAdmin` error renders as a form error; field-access select for readonly has no `write`; axe passes on each tab.
- [ ] **Step 2–4:** `npm test` FAIL → implement → `npm test && npm run lint && npm run typecheck` PASS.
- [ ] **Step 5: Commit** `feat(ui): security screen by model and entity`

---

### Task 9: End-to-end verification and docs

**Files:**
- Modify: `PRODUCT.md` (Phase 2 shipped line), `docs/superpowers/specs/2026-12-06-phase0-findings.md` (carry-over 4 → ✅ with pointer), `docs/dev-setup.md` (if not complete)

- [ ] **Step 1:** `npm run typecheck && npm run lint && npm test && npm run -w @rayfin-app/tests test` → all PASS (rayfin-local running, functions rebuilt).
- [ ] **Step 2:** Run the app (`run` skill / `docs/dev-setup.md`), sign in as a global admin, a model admin and a reader; check: grant with scope, field rule hides a column for the reader, masked cell in grid and detail, My access, change log entries. Screenshot each for the PR.
- [ ] **Step 3:** Add a "Deployed grants (phase 5)" note to `docs/dev-setup.md`: run `migrate --app-user <app identity name>` as the owner.
- [ ] **Step 4: Commit** `docs: phase 2 shipped`

---

## Follow-ups (deferred review findings, triaged "can wait" by the final review)

- T2: readEverywhere compares group counts — conservative (same group with differing roles → not filterable); safe, UI may under-offer filters.
- T2: authz.test attr fixture cast `as never` — use Partial<AttributeDto>.
- T1: app-grants CONTROL filter covers every non-mdm user schema — restrict to schemas named in mdm.Model (phase 5 relevance).
- T1: per-table grants need applyAppGrants rerun for new mdm tables (covered by setup + db:migrate).
- T1: APP_USER parsing assumes SQL auth (tests only).
- T3: history drops values of deleted attributes (behaviour change beyond brief, harmless).
- T3: loadRules adds one query per member call; no cache.
- T3: create `required` message uses bestAccess (row scope unknown) — wording only.
- T4: owners >1000 chars reports "At most 20 owners" — needs own message.
- T4: getCatalog loadRules per entity (N+1, concurrent) — one grouped query later.
- T4: addAttribute created-sensitive writes no fieldAccess log entry (auditor may want it).
- T4: updateAttribute TOCTOU (meta read before tx) — lock row in tx.
- T4: setOwners entityCode undefined → "does not exist" instead of validation error.
- T4: Assignment.id optional → `a.id!`.
- T5: missing tests — update narrowing model→entity and m→n; entity admin granting on its model; sensitive-attribute override.
- T5: deadlock victim surfaces as raw SQL error; inTx rollback on aborted tx may mask it.
- T5: cross-model move logged under new model only.
- T5: entity admins can't read any log (UI must handle).
- T5: lockRow existence oracle (invalid vs Forbidden), GUID ids.
- T5: last-admin test deletes shared global admin rows — add comment re fileParallelism:false.
- T5: scopes accepted on global grants (unruled extension; harmless).
- T6: popover doesn't follow trigger on scroll/resize or clamp at viewport edges.
- T6: jsdom stubs on HTMLDialogElement.prototype not restored (harmless, file isolation).
- T6: Popover finds trigger via document.querySelector instead of a ref.
- T7: revision table lists never-readable masked fields on every version row (noise).
- T7: disabled Sensitive checkbox on scope attr gives no reason.
- T7: ROLE_LABEL map local in MyAccess.
- T7: create form shows access 'none' fields as blank read-only inputs — could hide.
- T8: field access cells snap back until reload (no pending state) — likely noticed on slow Functions.
- T8: setErrors([]) on each save can clear another cell's error; messages don't name the cell.
- T8: edit dialog for model-wide/global grant silently keeps scopes — show read-only.
- T8: change log "Load more" failure replaces loaded entries.
- T8: owners textarea not re-synced to normalized server value.
- T8: treeLink/treeLabel duplicate AppShell rail classes.
- Fix wave: plain `db:migrate` without the admin connection fails on permissions instead of a clear message.
- Fix wave: CatalogDesigner shows "—" as default to an administrator whose own field override is `none`.
