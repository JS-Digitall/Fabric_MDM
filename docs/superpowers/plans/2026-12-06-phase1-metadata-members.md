# Phase 1 — Metadata & Members Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On rayfin-local, an administrator builds a "Customer" entity (with a "Region" reference entity) in the UI, and a steward creates, searches and retires Customer members. Every rule is enforced in Functions against the local SQL Server, and every member change is written to history.

**Architecture:** Approach B from phase 0. The `mdm` schema (metadata, role assignments, history) is created by versioned migrations. Each model is its own SQL schema and each entity is a real table, created by DDL that is generated from validated metadata. Rayfin Functions are the only path to the database. Each Function resolves the caller from host-verified claims, checks role, model/entity and row scope, validates input against metadata, and writes the entity row plus `mdm.MemberHistory` in one transaction. The React frontend calls the Functions through a typed client. Contracts live in `@rayfin-app/shared`.

**Tech Stack:**
- Rayfin SDK 2.1.0 and rayfin-local 0.3.4
- SQL Server 2025 Developer, reached through `mssql` 11
- TypeScript, Vitest 4
- React 19 + Vite + Tailwind 4
- AG Grid Community 34
- `vitest-axe` (dev dependency)

**Spec:** `docs/superpowers/specs/2026-12-06-fabric-mdm-design.md` (§2, §2a, §5.2–5.4, §6 rows B-01..07 / B-16 / B-29, §8 phase 1). Carry-overs: `docs/superpowers/specs/2026-12-06-phase0-findings.md` ("Carry into phase 1").

## Global Constraints

- **Never run** `npx rayfin up`, `npx rayfin dev`, `rayfin dev functions apply` or `npm run dev`. They touch Fabric. The only backend is `rayfin-local serve`, run from `pwsh` with `MDM_SQL_CONNECTION` set (see `docs/dev-setup.md`).
  - rayfin-local has no hot reload, so **restart serve after every change to functions or the schema**.
- **Functions are the only path to the MDM database.**
  - Don't use `ctx.sql`.
  - The caller is `ctx.getClaims().email` only. Never take an email or role from input.
- **Building SQL text:**
  - Identifiers go only through `ident` / `schemaIdent` (`^[A-Za-z][A-Za-z0-9_]{0,63}$`, bracket-quoted).
  - The only numbers spliced into DDL are integers validated by `columnType`.
  - Every value is a typed parameter. **No metadata value (such as a default value) is ever spliced into DDL.**
- **No physical deletion of members** (anti-goal). There is no delete Function. Retirement is a status.
- **Every Function signature:**
  - It takes exactly one parameter named `input`, plus `ctx`. Callers use `client.functions.<name>.invoke({ input })`.
  - Its input and output types are declared in `MdmFunctionsSchema` (`packages/shared/src/mdm.ts`).
- **Errors:**
  - Validation and business-rule failures are *returned* as `{ ok: false, errors: FieldError[] }`.
  - Authorization failures *throw* `Error('Forbidden: …')`.
  - Anything else throws.
- **Licences:** new runtime dependencies must be MIT, Apache-2.0 or BSD. A dev-only test tool may be MPL-2.0 (axe-core), because it never ships.
- **UI:**
  - Read `app/.agents/skills/app-design/SKILL.md` before any UI task.
  - Use Tailwind tokens from `packages/frontend/src/global.css`.
  - Keep `AuthGate`, the auth bootstrap and `assetAccess: protected` intact.
- **`npm run test:int` wipes the local MDM database** (it drops and re-migrates it). The reset refuses to run unless the server is `localhost` and the database name ends in `_dev` or `_test`.
- **Secrets:** never print `packages/tests/.env.local` or the connection string.
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Scope escape.** A steward scoped to `scope1 = EMEA` changes a member's region reference to `APAC`. The save is refused because the new row is outside their scope. Editing an APAC member is refused because the stored row is outside their scope. (Task 5)
2. **Lost update.** Two users load member version 3 and both save. The second save gets a `conflict` error and the first save's values survive. (Task 5)
3. **Mandatory attribute on a populated entity.**
   - With a default value, the attribute is added and existing members are backfilled.
   - Without a default, the admin gets a clear error and the table and metadata are unchanged. (Task 4)
4. **Paging over NULLs and duplicates.** Members are sorted by an optional attribute where several rows are NULL and others share a value. Paging with `pageSize` 4, ascending and descending, returns every member exactly once, in order. (Task 2)
5. **Values at type edges.** Each of these returns a field error and saves nothing:
   - 4001 characters into a length-4000 text
   - a decimal with more digits than the precision allows
   - `"abc"` into an int
   - 2^31 into an int
   - `"2026-13-40"` as a date
   - a reference to a missing or retired member

   A 38-digit decimal round-trips exactly. (Task 5)

## Decisions this plan makes (builder calls within the spec)

- **References are stored as the referenced member's `code`.**
  - Column type: `nvarchar(100)`, with an FK to the referenced table's unique `[code]`.
  - The spec says "uniqueidentifier FK". Storing codes follows §5.3 instead (members are identified by code across environments), needs no joins for reads, and makes scope copying trivial.
  - **Consequence:** a member's `code` is immutable once created.
- **Row scope values.**
  - `scopeN` holds the code of the member referenced by the entity's `scopeAttrN`.
  - When a caller's scope groups are built for an entity, a dimension the entity doesn't define (`scopeAttrN` is NULL) is dropped from each group. A model-wide scope therefore doesn't hide reference entities that have no scope.
- **Roles in phase 1:**
  - `administrator`: metadata, plus all members within its model/entity.
  - `steward`: reads and writes members.
  - `readonly`, `requestor`, `approver`: read members only.
  - Approval mode (`editMode = approval`) is stored but not offered in the UI. Saves to such an entity return `{ok:false, errors:[{code:'notSupported'}]}` until phase 3.
- **Out of scope for phase 1:**
  - Attribute permissions, sensitive-attribute masking, the role-assignment UI (phase 2). Assignments come from a CLI in this phase.
  - Retyping or dropping attributes (destructive; needs a confirm flow).
  - Metadata history.
- **Contracts and generated types.**
  - Function contracts are hand-written in `@rayfin-app/shared` (`MdmFunctionsSchema`).
  - The generated `functions/src/types.ts` is not regenerated locally (phase 0 showed this), and `rayfin dev functions apply` is on the never-run list.
  - A drift test compares `runtimemetadata.json` with the contract's function names.
- **Member paging in the UI** is "Load more" over the client-side row model. AG Grid's infinite model requests blocks out of order, which keyset cursors can't serve. Sorting is server-side.

## Carry-overs (phase 0 findings) → where they land

| # | Carry-over | Task |
|---|---|---|
| 1 | Indexes | 2 (status, reference columns). Indexes per attribute are deferred to phase 3 with a measurement |
| 2 | Keyset NULLs | 2 |
| 3 | Mandatory attribute backfill | 4 |
| 7 | Typed functions client | 1, 6 |
| 8 | Accessibility (axe) | 6, 7 |
| 11 | Typed parameters, decimals as strings | 2 |
| 12 | Regression tests through the save path, no GraphQL path | 5 |
| 13 | Scope by model/entity/role | 3 |
| 14 | Write path: scope check on the old and new row, history in the transaction | 5 |
| Minors | hasOwn, cursor validation, always select id, `in` cap, constraint names, schema+table transaction | 2 |
| Minors | loadCaller (normalized email, missing claim, trimmed email) | 3 |
| Minors | Root typecheck covers functions + tests, unit tests without rayfin-local, strict reachability check | 1 |

Deferred again: 4 least privilege (phase 2), 5 secrets and 6 token refresh (phase 5), 9 paste (phase 3), 10 owner risk docs (phase 5).

---

### Task 1: Contracts, migrations and harness

**Files:**
- Create:
  - `app/packages/shared/src/mdm.ts`
  - `app/packages/functions/src/migrations/index.ts`
  - `app/packages/functions/src/migrate.ts`
  - `app/packages/functions/src/cli/migrate.ts`
  - `app/packages/tests/src/db.ts`
  - `app/packages/tests/src/migrate.test.ts`
- Modify:
  - `app/packages/shared/src/index.ts` (re-export)
  - `app/packages/functions/package.json` and `tsconfig.json` (depend on and reference `@rayfin-app/shared`)
  - `app/packages/functions/src/function_app.ts` (remove `helloWorld`)
  - `app/tsconfig.json` (add `packages/functions` and `packages/tests` to references; tests needs a `tsconfig.json`)
  - `app/packages/tests/vitest.config.ts` (two projects: `unit` without globalSetup, `int` with it)
  - `app/packages/tests/src/setup.ts`
  - `app/packages/tests/src/client.ts`
  - `app/package.json` (`db:migrate` script)

**Interfaces:**
- Produces (`@rayfin-app/shared`, types only):
  ```ts
  type DataType = 'text'|'int'|'decimal'|'date'|'bool'|'reference';
  type MemberStatus = 'draft'|'active'|'inactive'|'blocked'|'retired';
  type Role = 'administrator'|'steward'|'requestor'|'approver'|'readonly';
  interface FieldError { field: string|null; code: 'required'|'type'|'tooLong'|'precision'|'range'|'reference'|'conflict'|'transition'|'duplicate'|'invalid'|'notSupported'; message: string }
  type Result<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };
  interface AttributeDto { code; name; dataType: DataType; length?; precision?; scale?; mandatory: boolean; defaultValue: string|null; displayOrder: number; displayWidth: number|null; description: string|null; reference: { modelCode: string; entityCode: string } | null }
  interface EntityDto { code; name; description: string|null; isReference: boolean; editMode: 'direct'|'approval'; scopeAttrs: [string|null, string|null, string|null]; attributes: AttributeDto[]; canAdmin: boolean; canWrite: boolean }
  interface ModelDto { code; name; description: string|null; entities: EntityDto[]; canAdmin: boolean }
  interface CatalogDto { caller: { email: string; canCreateModels: boolean }; models: ModelDto[] }
  type MemberValue = string | number | boolean | null;   // decimal & date travel as strings
  interface MemberRow { id: string; code: string; name: string|null; status: MemberStatus; version: number; modifiedBy: string|null; modifiedAt: string; values: Record<string, MemberValue> }
  interface Filter { field: string; op: 'eq'|'ne'|'lt'|'le'|'gt'|'ge'|'contains'|'startsWith'|'in'|'isNull'; value?: unknown }
  interface MemberQuery { modelCode; entityCode; search?: string; filters: Filter[]; orderBy: { field: string; dir: 'asc'|'desc' }[]; pageSize: number; after?: string }
  interface HistoryEntry { version: number; status: MemberStatus; values: Record<string, MemberValue>; name: string|null; changedBy: string; changedAt: string; channel: 'ui'|'grid'|'import'|'api'|'rollback' }
  type MdmFunctionsSchema = {
    getCatalog:        { input: { input: Record<string, never> }; output: CatalogDto };
    createModel:       { input: { input: { code; name; description?: string } }; output: Result<ModelDto> };
    createEntity:      { input: { input: { modelCode; code; name; description?; isReference: boolean; scopeAttrs?: [string|null, string|null, string|null] } }; output: Result<EntityDto> };
    addAttribute:      { input: { input: { modelCode; entityCode; attribute: Omit<AttributeDto,'displayOrder'> & { displayOrder?: number } } }; output: Result<AttributeDto> };
    updateAttribute:   { input: { input: { modelCode; entityCode; code; name?; description?; displayOrder?; displayWidth?: number|null } }; output: Result<AttributeDto> };
    setScopeAttrs:     { input: { input: { modelCode; entityCode; scopeAttrs: [string|null, string|null, string|null] } }; output: Result<EntityDto> };
    queryMembers:      { input: { input: MemberQuery }; output: { rows: MemberRow[]; nextCursor: string|null } };
    getMember:         { input: { input: { modelCode; entityCode; code } }; output: MemberRow | null };
    createMember:      { input: { input: { modelCode; entityCode; code; name?: string|null; values: Record<string, MemberValue>; channel?: 'ui'|'api' } }; output: Result<MemberRow> };
    updateMember:      { input: { input: { modelCode; entityCode; code; expectedVersion: number; name?: string|null; values: Record<string, MemberValue>; channel?: 'ui'|'api' } }; output: Result<MemberRow> };
    setMemberStatus:   { input: { input: { modelCode; entityCode; code; expectedVersion: number; status: MemberStatus; channel?: 'ui'|'api' } }; output: Result<MemberRow> };
    getMemberHistory:  { input: { input: { modelCode; entityCode; code } }; output: HistoryEntry[] };
  };
  ```
  (Unannotated fields above are `string`.)
- Produces (functions):
  - `migrate(db: sql.ConnectionPool): Promise<number[]>` returns the versions applied.
  - CLI `node dist/src/cli/migrate.js [--grant <email>:<role>[:<model>[:<entity>]]]...`
- Produces (tests):
  - `resetDb(): Promise<void>` (guarded)
  - `grant(email, role, opts?: { model?: string; entity?: string; scope1?: string; scope2?: string; scope3?: string }): Promise<void>`
  - `uniqueCode(prefix): string` returns `<prefix><base36 time+counter>`, ≤ 20 characters
  - `signInAs` returns a client typed with `functionsService<MdmFunctionsSchema>()`

Migration 1 creates these tables (all `datetime2(3)`, ids `uniqueidentifier DEFAULT NEWSEQUENTIALID()`):
- `mdm.SchemaVersion` (version PK, appliedAt)
- `mdm.Model` (id, code nvarchar(64) UNIQUE, name nvarchar(200) NOT NULL, description nvarchar(2000), owners nvarchar(1000), createdBy, createdAt)
- `mdm.Entity`
  - id, modelId FK, code nvarchar(64), name, description, isReference bit
  - editMode, CHECK direct|approval, default direct
  - scopeAttr1..3 nvarchar(64) NULL, owners
  - UNIQUE (modelId, code)
- `mdm.Attribute`
  - id, entityId FK, code nvarchar(64), name nvarchar(200), description
  - dataType CHECK (the 6 types)
  - length, precision, scale int NULL; mandatory bit
  - defaultValue nvarchar(4000) NULL
  - displayOrder int, displayWidth int NULL, isSensitive bit default 0
  - referenceEntityId FK NULL
  - UNIQUE (entityId, code)
- `mdm.RoleAssignment`
  - id, userEmail nvarchar(254) with CHECK (userEmail = LOWER(LTRIM(RTRIM(userEmail)))), indexed
  - role CHECK (the 5 roles)
  - modelCode, entityCode, scope1..3 nvarchar(100) NULL
- `mdm.MemberHistory`
  - id bigint IDENTITY PK
  - modelCode, entityCode, memberCode
  - version int, status, name, [values] nvarchar(max)
  - changedBy, changedAt, channel CHECK (the 5 channels)
  - changeRequestId uniqueidentifier NULL
  - UNIQUE (modelCode, entityCode, memberCode, version)

Each migration is an array of batch strings, applied in one transaction with its `SchemaVersion` row.

- [ ] **Step 1: Write the failing tests**
  - `migrate.test.ts` (int project):
    - `migrate twice applies nothing the second time`: after globalSetup's migrate, `await migrate(db)` returns `[]`.
    - `role assignment emails must be stored normalized`: inserting `' Admin@Example.com'` fails with a CHECK violation.

- [ ] **Step 2: Run and see them fail**
  Run (from `app/`): `npm run -w @rayfin-app/tests test -- --project unit`, then `npm run test:int`.
  Expected: FAIL (`migrate` doesn't exist).

- [ ] **Step 3: Implement contracts, migrations, runner, CLI and harness changes**
  - **`setup.ts`:**
    - Require `r.ok` and a JSON body with a string `publishableKey`. Keep the 3 s timeout and the existing message.
    - Then `await resetDb(); await migrate(db)`.
  - **`resetDb`:**
    - Refuse unless the connection's server is `localhost`/`127.0.0.1` and the DB name matches `/_(dev|test)$/`.
    - Drop all foreign keys, then all tables, then all schemas except `dbo`/`sys`/`guest`/`INFORMATION_SCHEMA`.
  - **`db:migrate` script:** `npm run -w rayfin-functions build && node --env-file=packages/tests/.env.local packages/functions/dist/src/cli/migrate.js`. `--grant` inserts a normalized assignment if an identical one is missing.
  - **Function registration:** functions now `import type` from `@rayfin-app/shared` only, so nothing from shared exists at runtime.
  - **Remove `helloWorld`** and its frontend references, if any.

- [ ] **Step 4: Restart serve and run all the tests**
  Run (`pwsh`): restart `rayfin-local serve -C app --reset --sign-in-as none` with `MDM_SQL_CONNECTION` set. Then from `app/` run `npm run test:int`, `npm test`, and `npm run typecheck`.
  Expected: all pass. `npm run typecheck` now covers `functions` and `tests`, and the test client is typed with `MdmFunctionsSchema`.

- [ ] **Step 5: Commit**
  `feat(mdm): contracts, mdm schema migrations, test harness reset`

---

### Task 2: Query layer v2 (typed fields, NULL-safe keyset, entity DDL)

**Files:**
- Modify:
  - `app/packages/functions/src/query.ts`
  - `app/packages/tests/src/query.test.ts` (unit)
- Create:
  - `app/packages/tests/src/query.int.test.ts` (int)

**Interfaces:**
- Consumes: `DataType`, `Filter`, `MemberValue` from shared.
- Produces:
  ```ts
  interface FieldDef { code: string; type: DataType | 'uuid' | 'status'; length?: number; precision?: number; scale?: number; mandatory: boolean; reference?: { modelCode: string; entityCode: string } }
  const SYSTEM_FIELDS: FieldDef[]     // id(uuid), code(text 100), name(text 200), status, scope1..3(text 100), version(int), modifiedBy(text 254), modifiedAt(date)
  const RESERVED_ATTRIBUTE_CODES: Set<string>   // lower-cased SYSTEM_FIELDS codes
  interface SqlParam { type: sql.ISqlType | (() => sql.ISqlType); value: unknown }
  function ident(name: string): string;  function schemaIdent(model: string): string;
  function columnType(f: FieldDef): string;   // reference → nvarchar(100)
  function paramFor(f: FieldDef, value: unknown): { sqlRef: (name: string) => string; param: SqlParam };  // decimal → NVarChar(60) + `CAST(@p AS decimal(p,s))`; date → DateTime2(3); int → Int; bool → Bit; text/reference/status → NVarChar(len)
  function selectList(fields: FieldDef[]): string;   // decimals as CONVERT(nvarchar(60), col) AS [col]; always includes [id]
  function buildSelect(model: string, entity: string, readable: FieldDef[], req: Omit<MemberQuery,'modelCode'|'entityCode'>, scope: ScopeGroup[]): { text: string; params: Record<string, SqlParam> };
  function cursorFor(row: Record<string, unknown>, orderBy: MemberQuery['orderBy']): string;
  function createEntityTable(tx: sql.Transaction, model: string, entity: string): Promise<void>;     // system columns only; index on [status]
  function addColumn(tx: sql.Transaction, model: string, entity: string, f: FieldDef, backfill?: unknown): Promise<void>;
  ```
  - `ScopeGroup` keeps the same meaning as before.
  - `addColumn` adds the column as NULL. With `backfill`, it runs `UPDATE … SET col = <typed param> WHERE col IS NULL`. If `f.mandatory`, it then runs `ALTER COLUMN … NOT NULL`.
  - A reference column gets an FK to `[refModel].[refEntity]([code])` and a nonclustered index.
  - **No literal values in DDL.**

- [ ] **Step 1: Write the failing tests**
  - **Unit, in `query.test.ts`** (keep the existing tests, adapted to `FieldDef`):
    - `op name from the prototype is rejected`: an `op: 'toString'` filter throws `/operator/`.
    - `malformed cursor gives a clean error`: `after: 'not-base64-json'` and `after: base64('[{"a":1}]')` both throw `/invalid cursor/i`.
    - `in list over 500 values is refused`: throws `/too many/i`.
    - `id is always selected` even when `readable` lacks it: the text contains `[id]` in the select list.
    - `decimal filters compare against CAST(@p AS decimal(p,s))` and the param type is NVarChar.
    - `search adds code/name LIKE predicates` with escaping.
    - `attribute codes colliding with system columns are reserved`: `RESERVED_ATTRIBUTE_CODES.has('modifiedat')`.
  - **Int, in `query.int.test.ts`:**
    - `pages through NULLs and duplicates exactly once`. Create an entity with an optional text attribute `grp` and 25 members:
      - grp = NULL for 7 of them
      - 'b' for 9
      - 'a' for 5
      - unique values for the rest

      For `dir` asc and desc, page with `pageSize: 4` through `buildSelect` + `cursorFor`. Assert that the concatenated codes equal `SELECT code … ORDER BY grp <dir>, id ASC` from `sqlAdmin`, with no duplicates.
    - `38-digit decimal round-trips exactly`: `decimal(38,4)` with value `'1234567890123456789012345678901234.5678'`. Write it through `paramFor` and read it back through `selectList`. Expect the identical string. Also filter `eq` on it and expect 1 row.
    - `date cursor does not repeat or skip rows in the same millisecond`: 6 members with identical `modifiedAt`. Paging by `modifiedAt` desc with pageSize 4 yields 6 distinct rows.
    - `addColumn with backfill makes a mandatory column on a populated table`: a 3-row table plus a mandatory int with backfill 0 gives `COUNT(*) WHERE col = 0` = 3, and the column is NOT NULL in `sys.columns`.
    - `createEntityTable rolls back with its transaction`: start a transaction, create the table, roll back. `OBJECT_ID` is NULL.

- [ ] **Step 2: Run and see them fail**
  Run: `npm run -w @rayfin-app/tests test -- --project unit`, then `npm run test:int`.
  Expected: FAIL (new functions are missing, and the NULL paging test is RED or throws).

- [ ] **Step 3: Implement**
  - **NULL-safe seek:**
    - Treat NULL as the lowest value (SQL Server's ascending order).
    - For each order column `c` with cursor value `v`:
      - "after" for asc with `v` NULL means `c IS NOT NULL`; with `v` non-NULL it means `c > v`.
      - For desc with `v` NULL there is nothing after; with `v` non-NULL it means `c < v OR c IS NULL`.
      - "equal" means `c IS NULL` when `v` is NULL, otherwise `c = v`.
    - Build the usual OR-of-prefixes expansion from these.
    - Remove the `shortcut:` comment.
  - **Cursor:** JSON array of primitives (string|number|boolean|null), length = orderBy + 1. Anything else is `invalid cursor`.
  - **`createEntityTable`:**
    - Runs inside the caller's transaction.
    - Does `IF SCHEMA_ID … EXEC('CREATE SCHEMA …')` and `CREATE TABLE`, with unnamed constraints (SQL Server names them).

- [ ] **Step 4: Run and see them pass**
  Run the same two commands.
  Expected: PASS, with nothing else regressing.

- [ ] **Step 5: Commit**
  `feat(query): typed params, NULL-safe keyset, transactional entity DDL`

---

### Task 3: Caller authorization

**Files:**
- Create:
  - `app/packages/functions/src/mdm/authz.ts`
  - `app/packages/tests/src/authz.test.ts` (unit)
- Modify:
  - `app/packages/functions/src/db.ts` (`loadCaller`)

**Interfaces:**
- Consumes: `Assignment` / `CallerRoles` from `db.ts`, `ScopeGroup` from `query.ts`.
- Produces:
  ```ts
  type AccessOp = 'read' | 'write' | 'admin';
  function callerEmail(ctx: SqlContext): string;          // trimmed + lower-cased claim; throws 'Forbidden: no email claim' if missing
  function canCreateModels(c: CallerRoles): boolean;      // administrator with modelCode NULL
  function scopeFor(c: CallerRoles, model: string, entity: string, op: AccessOp, scopeAttrs: [string|null,string|null,string|null]): ScopeGroup[] | null;   // null = no access at all
  function requireScope(...same args): ScopeGroup[];     // throws 'Forbidden: <op> on <model>.<entity>' when null
  ```
- `loadCaller(db, email)` queries `WHERE userEmail = @email` (the column is normalized by its CHECK).

**Rules** (codes compared case-insensitively):
- **Matching assignments:** an assignment matches when its `modelCode` is NULL or equals `model`, and its `entityCode` is NULL or equals `entity`.
- **Which roles grant what:**
  - `read`: any role.
  - `write`: `steward` or `administrator`.
  - `admin`: `administrator`.
- **Scope groups:** each matching assignment of a qualifying role gives one group from its non-NULL `scope1..3`. Keys for dimensions whose `scopeAttrN` is NULL are dropped.
- **Results:**
  - No qualifying assignment gives `null`.
  - A group that ends up `{}` means unrestricted.
  - `admin` ignores scope and returns `[{}]` when allowed.

- [ ] **Step 1: Write the failing tests**
  In `authz.test.ts`, one `test` per line:
  - `steward on model A gets nothing on model B` → `null`
  - `steward scoped EMEA on an entity without scopeAttr1 is unrestricted there` → `[{}]`
  - `steward scoped EMEA on an entity with scopeAttr1 gets [{scope1:'EMEA'}]`
  - `two assignments add up` → two groups
  - `readonly can read but not write` → read `[{}]`, write `null`
  - `requestor and approver are read-only in phase 1`
  - `entity-level administrator can admin that entity only, cannot create models`
  - `model codes match case-insensitively`
  - `callerEmail trims and lower-cases; missing claim throws Forbidden`

- [ ] **Step 2: Run and see them fail**
  `npm run -w @rayfin-app/tests test -- --project unit`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement `authz.ts` and the `loadCaller` change**

- [ ] **Step 4: Run and see them pass**
  Same command. Expected: PASS.

- [ ] **Step 5: Commit**
  `feat(authz): role, model/entity and scope resolution per operation`

---

### Task 4: Metadata Functions (B-01..05)

**Files:**
- Create:
  - `app/packages/functions/src/mdm/catalog.ts` (load metadata)
  - `app/packages/functions/src/mdm/catalog-functions.ts`
  - `app/packages/functions/src/mdm/validate.ts` (`coerce` only)
  - `app/packages/tests/src/validate.test.ts` (unit)
  - `app/packages/tests/src/catalog.int.test.ts`
- Modify:
  - `app/packages/functions/src/function_app.ts` (import the module)

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `loadEntity(db, model, entity): Promise<EntityMeta | null>`. `EntityMeta` = `EntityDto` without the `can*` flags, plus `fields: FieldDef[]` (system + attributes, in displayOrder).
  - The Functions `getCatalog`, `createModel`, `createEntity`, `addAttribute`, `updateAttribute`, `setScopeAttrs`, as in `MdmFunctionsSchema`.

**Rules:**
- **Codes:**
  - All model, entity and attribute codes are checked by the identifier regex.
  - Model codes: reserved schemas are refused.
  - Entity codes: those starting with `v_` (published views) are refused.
  - Attribute codes: those in `RESERVED_ATTRIBUTE_CODES` are refused.
  - All of these refusals return `{ok:false, errors:[{field:'code', code:'invalid'}]}`.
  - A duplicate code (case-insensitive) returns `code:'duplicate'`.
- **Writes:** each metadata write and its DDL run in one transaction.
- **`getCatalog`:**
  - Returns only the models and entities where the caller has `read`.
  - Sets `canAdmin` / `canWrite` per entity, and `canCreateModels`.
  - A caller with no assignments gets `{ models: [] }`. That is not an error.
- **`addAttribute`:**
  - `defaultValue` is validated against the attribute's type first (Task 5's `coerce`, see below).
  - Mandatory on a populated table without a default returns a `required` error on `defaultValue`, and nothing is changed.
  - A `reference` attribute needs an existing target entity.
  - `length` 1..4000, or `null` for max; `precision` 1..38; `scale` 0..precision. These are the `columnType` rules surfaced as field errors.
- **`setScopeAttrs`:** each non-null code must be a `reference` attribute of this entity. Existing rows get their `scopeN` recomputed in the same transaction.

**Value parser** (created here because default values need it; Task 5 builds on it): `app/packages/functions/src/mdm/validate.ts` exports `coerce(f: FieldDef, v: unknown): { ok: true; value: unknown } | { ok: false; error: FieldError }`. Rules per type:
- text: string, length ≤ `length` (`tooLong`; never truncated)
- int: safe integer in −2^31..2^31−1, from a number or an integer string (`type` / `range`)
- decimal: string or number matching `^-?\d+(\.\d+)?$` with integer digits ≤ p−s and fraction digits ≤ s (`precision`). Returned as a string.
- date: ISO `YYYY-MM-DD` or a full ISO timestamp that round-trips through `Date` (`type`)
- bool: boolean
- reference: string code (existence is checked later)

- [ ] **Step 1: Write the failing tests**
  In `validate.test.ts` (unit), one `coerce` test per Review Focus #5 edge:
  - 4001 characters gives `tooLong`
  - `'12345678901234567890.1'` on decimal(18,2) gives `precision`
  - `'abc'` and `2147483648` on int give `type` / `range`
  - `'2026-13-40'` gives `type`
  - the 38-digit decimal passes and comes back as an identical string

  In `catalog.int.test.ts`. Users: `admin@example.com` (administrator, global) and `steward@example.com` (steward on the test model), granted via `grant`.
  - `admin creates model, entity and attributes; getCatalog shows them in displayOrder`
  - `steward cannot create models or attributes`: `rejects.toThrow(/forbidden/i)`
  - `user without assignments gets an empty catalog`
  - `reserved and invalid codes are field errors`: model `mdm`, entity `v_x`, attribute `status`, attribute `9abc`
  - `duplicate entity code differing only in case is refused`
  - `reference attribute creates an FK to the target's code`: check `sys.foreign_keys` via `sqlAdmin`
  - `mandatory attribute on populated entity needs a default`:
    - Insert 2 rows via `sqlAdmin`.
    - Without a default the result is `{ok:false}`, and the column is absent from `sys.columns`.
    - With default `'0'` on an int, `ok`, and both rows hold 0.
  - `decimal precision 39 and text length 0 are field errors`
  - `setScopeAttrs recomputes scope1 from the referenced code`
  - `invalid default value for the type is a field error`: int with default `'abc'`

- [ ] **Step 2: Run and see them fail**
  Restart serve. `npm run -w @rayfin-app/tests test -- --project unit` and `npm run test:int`. Expected: FAIL (`coerce` is missing and the Functions are not registered).

- [ ] **Step 3: Implement `catalog.ts`, `validate.ts#coerce`, `catalog-functions.ts`**
  - Every handler starts with `const db = await getPool(ctx); const caller = await loadCaller(db, callerEmail(ctx));`.
  - Results are built with the `Result` helpers.

- [ ] **Step 4: Restart serve, run and see them pass**
  `npm run test:int`. Expected: PASS.

- [ ] **Step 5: Commit**
  `feat(mdm): metadata functions for models, entities, attributes`

---

### Task 5: Member Functions (B-04..07, B-16)

**Files:**
- Modify:
  - `app/packages/functions/src/mdm/validate.ts`
- Create:
  - `app/packages/functions/src/mdm/member-functions.ts`
  - `app/packages/tests/src/contract.test.ts` (unit)
  - `app/packages/tests/src/validate.test.ts` (unit)
  - `app/packages/tests/src/members.int.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces:
  - **`validateValues(entity: EntityMeta, values, mode: 'create'|'update'): { ok: true; values: Record<string, unknown> } | { ok: false; errors: FieldError[] }`:**
    - Unknown or system field: `invalid`.
    - On create, a missing value gets the default; a missing mandatory value is `required`. On update, an explicit `null` on a mandatory attribute is `required`.
    - All errors are collected; it doesn't stop at the first.
  - **`TRANSITIONS: Record<MemberStatus, MemberStatus[]>`:**
    - draft → active, retired
    - active → inactive, blocked, retired
    - inactive → active, retired
    - blocked → active, retired
    - retired → (none)
  - The Functions `queryMembers`, `getMember`, `createMember`, `updateMember`, `setMemberStatus`, `getMemberHistory`.

**Write rules** (`createMember`, `updateMember`, `setMemberStatus`):
- **Order of steps:**
  1. `requireScope(…, 'write', …)`.
  2. An entity with `editMode` approval gets `notSupported`.
  3. `validateValues`.
  4. Reference check: each reference value must exist in the target table with status ≠ retired (`reference`), read in the same transaction.
  5. Compute `scope1..3` from the scope attributes of the **new** row and check them against the caller's groups (`invalid` on `field` = that scope attribute: "outside your scope").
  6. Update with `WHERE code = @code AND version = @expectedVersion AND <scope predicate on the stored row>`.
     - 0 rows affected: if the member exists inside the caller's scope it's a `conflict`; otherwise `Forbidden`.
     - Members outside the caller's scope are indistinguishable from missing ones (no existence leak).
  7. Bump `version` and insert the `MemberHistory` snapshot (all attribute values after the change, plus name, status and channel), **in the same transaction**.
- **`createMember`:**
  - Status is always `draft` and version 1.
  - `code` must be an identifier-like business key: `^[A-Za-z0-9][A-Za-z0-9_.\-]{0,99}$`.
  - A duplicate code is `duplicate`.
- **Retired members:** `updateMember` returns `transition` ("retired members are read-only").
- **`setMemberStatus`:** an illegal transition is a `transition` error.
- **Reads:**
  - `queryMembers` / `getMember` / `getMemberHistory` use `requireScope(…, 'read', …)` and the scope predicate. A member out of scope returns `null` or `[]`, not Forbidden.

- [ ] **Step 1: Write the failing tests**
  - **`contract.test.ts` (unit):**
    ```ts
    const MDM_FUNCTION_NAMES = ['getCatalog','createModel','createEntity','addAttribute','updateAttribute','setScopeAttrs','queryMembers','getMember','createMember','updateMember','setMemberStatus','getMemberHistory'] as const satisfies readonly (keyof MdmFunctionsSchema)[];
    test('every contract function is registered and every registered function is in the contract', () => {
      const meta = JSON.parse(readFileSync('../functions/runtimemetadata.json', 'utf8'));
      expect(meta.functions.map((f: { functionName: string }) => f.functionName).sort()).toEqual([...MDM_FUNCTION_NAMES].sort());
    });
    test('every registered function takes exactly one parameter named input', () => { /* each f.delegateParameters filtered !isFabricParameter → names equal ['input'] */ });
    test('there is no delete function', () => { /* no registered name matches /delete|remove|purge/i */ });
    ```
    Plus a type-level check (`expectTypeOf`) that `keyof MdmFunctionsSchema` equals the union of `MDM_FUNCTION_NAMES`.
  - **`validate.test.ts` (unit), additions:** defaults applied on create, `required` on missing mandatory, `invalid` on `status` passed as a value, and errors collected for 3 bad fields at once.
  - **`members.int.test.ts`.** Fixture: model `uniqueCode('crm')` with:
    - `Region` (isReference) holding EMEA, APAC and a retired OLD
    - `Customer` with attributes `region` (reference → Region, mandatory), `revenue` (decimal 38,4), `segment` (text 20, default `'SMB'`), `founded` (date), and `scopeAttrs ['region', null, null]`

    Users: admin (global), `steward.emea@example.com` (steward on the model, `scope1 = 'EMEA'`), `reader@example.com` (readonly).
    - `steward creates a draft member with defaults and history v1`
    - `steward cannot create or move a member outside EMEA`: create with region APAC is refused. Updating an EMEA member to region APAC is refused, and the stored row is unchanged (Review Focus #1).
    - `steward cannot see or edit APAC members`: `getMember` → `null`, `updateMember` → Forbidden
    - `concurrent update: second save gets conflict, first value survives` (Review Focus #2)
    - `lifecycle: draft→active→retired allowed; retired→active and editing retired refused`
    - `reference to retired or missing Region is a field error`
    - `too-long text and over-precise decimal are rejected through the save function; nothing is written` (carry-over 12)
    - `38-digit decimal round-trips through createMember and getMember` (carry-over 12)
    - `search, filter and sort: queryMembers with search 'acme', filter status eq active, orderBy revenue desc returns the expected codes`
    - `reader can query but not write`
    - `history lists every version with channel and changedBy`
    - `history and row change are atomic`: force a history insert failure by inserting a conflicting `MemberHistory` row for version 2 via `sqlAdmin` first. `updateMember` then fails, and the row still has version 1.
    - `no Rayfin data path reaches MDM tables`: the data API has no `Customer` / `Region` entity. Calling `client.data.Customer` (cast) rejects (carry-over 12).

- [ ] **Step 2: Run and see them fail**
  Restart serve. `npm run -w @rayfin-app/tests test -- --project unit` and `npm run test:int`. Expected: FAIL.

- [ ] **Step 3: Implement `validate.ts` and `member-functions.ts`**

- [ ] **Step 4: Restart serve, run everything and see it pass**
  `npm run test:int`, `npm run -w @rayfin-app/tests test -- --project unit`, `npm run typecheck`.
  Expected: PASS, including the contract test (12 functions, each with one `input` parameter).

- [ ] **Step 5: Commit**
  `feat(mdm): member functions with validation, lifecycle, scope and history`

---

### Task 6: Frontend shell, typed client, model designer (B-01..05 UI)

**Files:**
- Create:
  - `app/packages/frontend/src/lib/mdm.ts`
  - `src/mdm/route.ts`
  - `src/mdm/AppShell.tsx`
  - `src/mdm/CatalogDesigner.tsx`
  - `src/mdm/AttributeForm.tsx`
  - `src/mdm/*.spec.tsx`
- Modify:
  - `src/lib/rayfin-client.ts` (`functionsService<MdmFunctionsSchema>()`; drop the untyped shortcut)
  - `src/App.tsx`, `App.spec.tsx`
  - Welcome cleanup per `app/README.md`
  - `src/test/setup.ts` (register `vitest-axe` matchers)
  - `packages/frontend/package.json` (`vitest-axe` dev dependency)

**Interfaces:**
- Consumes: `MdmFunctionsSchema` and the DTOs from `@rayfin-app/shared`.
- Produces:
  - `mdm<K extends keyof MdmFunctionsSchema>(name: K, input: MdmFunctionsSchema[K]['input']['input']): Promise<MdmFunctionsSchema[K]['output']>`, the only way components call Functions. Tests mock it.
  - `Route = { view: 'home' } | { view: 'model'; model: string } | { view: 'entity'; model: string; entity: string } | { view: 'member'; model: string; entity: string; code: string } | { view: 'newMember'; model: string; entity: string }`
  - `parseRoute(hash: string): Route` and `formatRoute(r: Route): string`, with hash format `#/m/<model>/e/<entity>[/new | /c/<code>]`.
  - `useRoute(): [Route, (r: Route) => void]`
- **Screens:**
  - `AppShell`: header with app name and the caller's email, a sidebar tree of models → entities from `getCatalog`, and main content by route.
  - `CatalogDesigner` (admins only, gated by `canCreateModels` / `canAdmin`):
    - a create-model form
    - per model, an entity list and a create-entity form (with "reference data" checkbox)
    - per entity, an attribute table plus `AttributeForm`
    - scope attribute pickers (select from the entity's reference attributes) calling `setScopeAttrs`
  - Field errors from `Result` render next to their input. They are linked with `aria-describedby` and announced through `role="alert"`.

- [ ] **Step 1: Write the failing tests** (Vitest + Testing Library, with `vi.mock('@/lib/mdm')`)
  - `route.spec.ts`: `parseRoute(formatRoute(r))` round-trips every Route variant. Unknown hashes give `home`.
  - `AppShell.spec.tsx`: renders model and entity names from a mocked catalog. A non-admin doesn't see "New model".
  - `CatalogDesigner.spec.tsx`:
    - submitting "New model" calls `mdm('createModel', {code:'crm', name:'CRM'})`
    - a `{ok:false, errors:[{field:'code', code:'invalid', message:'…'}]}` result shows the message linked to the Code input (`toHaveAccessibleDescription`)
  - `AttributeForm.spec.tsx`:
    - type `decimal` shows precision and scale inputs
    - type `reference` shows a target-entity select listing catalog entities
    - mandatory + no default submits and surfaces the server `required` error on Default value
  - Each screen spec ends with `expect(await axe(container)).toHaveNoViolations()`.

- [ ] **Step 2: Run and see them fail**
  `npm test` (frontend). Expected: FAIL.

- [ ] **Step 3: Implement**
  - Follow the app-design skill.
  - Every input has a visible `<label>`. Buttons have text, and keyboard order follows visual order.
  - Loading and error states are explicit (AGENTS.md: no permanent spinners).

- [ ] **Step 4: Run and see them pass**
  `npm test`, `npm run lint`, `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit**
  `feat(ui): app shell, typed MDM client, model designer`

---

### Task 7: Member list, search and detail (B-04..07, B-16 UI)

**Files:**
- Create:
  - `app/packages/frontend/src/mdm/MemberList.tsx`
  - `src/mdm/MemberDetail.tsx`
  - `src/mdm/valueInput.tsx` (one input per DataType)
  - specs
- Modify:
  - `src/mdm/AppShell.tsx` (route `entity` → MemberList, `member` / `newMember` → MemberDetail)

**Interfaces:**
- Consumes: Task 6's `mdm`, `useRoute`, DTOs.
- **`MemberList`:**
  - AG Grid (client-side row model), columns: code, name, status, then attributes in displayOrder with `displayWidth`.
  - Search box (`search`) and status filter (`filters: [{field:'status', op:'in', value:[…]}]`).
  - Header-click sort is sent as `orderBy`, and the list re-queries from the start. Disable client sorting with a comparator that returns 0.
  - A "Load more" button appends `nextCursor` pages and is hidden when `nextCursor` is null.
  - Row activation (Enter or double-click) navigates to `member`. A "New member" button shows when `canWrite`.
- **`MemberDetail`:**
  - Form for code (create only), name and each attribute via `valueInput`.
    - decimal: text input with `inputMode="decimal"`, value kept as a string
    - date: `<input type="date">`
    - bool: checkbox
    - reference: select loaded via `queryMembers` on the target entity (status ≠ retired, pageSize 500)
  - Save calls `createMember` / `updateMember` with `expectedVersion` and `channel:'ui'`.
  - Status buttons show only the legal transitions from the current status, read from a copy of `TRANSITIONS` in `src/mdm/lifecycle.ts`. (`@rayfin-app/shared` is type-only, so the map is mirrored there.) The server stays authoritative.
  - A `conflict` result shows "Someone else changed this member. Reload to see their version." with a Reload button.
  - The history section lists `getMemberHistory` entries, newest first.

- [ ] **Step 1: Write the failing tests** (mocked `mdm`)
  - `MemberList.spec.tsx`:
    - typing in search and pressing Enter calls `queryMembers` with `search`
    - clicking the "Revenue" header calls it with `orderBy [{field:'revenue', dir:'asc'}]`
    - "Load more" passes `after` = the previous `nextCursor`, then disappears when `null` is returned
    - axe clean
  - `MemberDetail.spec.tsx`:
    - a field error on `revenue` renders linked to the Revenue input
    - a `conflict` result shows the reload message
    - a member in `draft` shows "Activate" and "Retire" and no "Block"
    - a `retired` member renders read-only, with no Save
    - history renders newest first
    - axe clean
  - `valueInput.spec.tsx`: decimal input keeps `'1234567890123456789012345678901234.5678'` unchanged in `onChange`.

- [ ] **Step 2: Run and see them fail**
  `npm test`. Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run and see them pass**
  `npm test`, `npm run lint`, `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit**
  `feat(ui): member list with search, detail form, lifecycle and history`

---

### Task 8: Exit walkthrough, docs

**Files:**
- Modify:
  - `docs/dev-setup.md` (migrate, grant, the test DB wipe warning, `--sign-in-as user:<email>` for role walkthroughs)
  - `docs/superpowers/specs/2026-12-06-phase0-findings.md` (mark carry-overs done or deferred with phase)
  - `README.md` (status line)
- Create:
  - `docs/requirements.md` (spec §10: B-01..B-32 restated in neutral words, one line each, no client names or verbatim text; read `MDS_Requirements.xlsx` locally, never commit it)

- [ ] **Step 1: Prepare a clean local DB**
  Run from `app/`: `npm run db:migrate -- --grant admin@example.com:administrator --grant steward@example.com:steward`, after a `npm run test:int` (which leaves a clean, migrated DB).
  Expected: the CLI prints the applied versions (possibly none) and the 2 grants.

- [ ] **Step 2: Admin walkthrough in the browser** (built-in browser, `http://localhost:5173`, serve started with `--sign-in-as user:admin@example.com`)
  Using the keyboard only:
  - Create model `crm`.
  - Create entity `Region` (reference data) with members EMEA and APAC (created and activated via the member screens).
  - Create entity `Customer` with attributes:
    - `region` (reference → Region, mandatory)
    - `revenue` (decimal 18,2)
    - `segment` (text 20, default SMB)
    - `founded` (date)

  Expected: the sidebar shows both entities, and the attribute table lists the attributes in order.

- [ ] **Step 3: Steward walkthrough** (restart serve with `--sign-in-as user:steward@example.com`)
  - Create 3 customers. One save leaves the region empty and shows a "required" error on Region.
  - Activate them, search by name, sort by revenue, retire one, and check that the history shows 3 versions for it.

  Expected: every step works, the retired member is read-only, and no console errors appear (`read_console_messages` with `onlyErrors`).

- [ ] **Step 4: Update the docs and run the full gate**
  Run from `app/`, serially:
  - `npm run typecheck`
  - `npm run build`
  - `npm run lint`
  - `npm test`
  - `npm run -w @rayfin-app/tests test -- --project unit`
  - `npm run test:int`

  Expected: all green.

- [ ] **Step 5: Commit**
  `docs: phase 1 exit walkthrough, dev setup, neutral requirements`
