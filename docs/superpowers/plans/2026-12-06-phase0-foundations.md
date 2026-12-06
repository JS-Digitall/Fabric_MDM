# Phase 0 — Foundations & Spikes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A scaffolded Fabric App (Rayfin Universal App) that runs on rayfin-local with an automated test harness, plus written answers from three throwaway spikes (S1 security, S2 slot-store performance, S3 grid) that decide how phase 1 is built.

**Architecture:** Rayfin Universal App (`packages/frontend`, `packages/data`, `packages/shared`, `packages/functions`) served by `rayfin-local serve` on SQLite. Integration tests (Vitest, Node) sign in as local users and call the GraphQL data API and Functions on `http://localhost:7171`. Spike code lives under `spikes/` and is deleted or rewritten after phase 0. Only the scaffold, harness and findings doc are kept.

**Tech Stack:** Node ≥ 20 (machine has v24.18.0), TypeScript, Rayfin SDK/CLI (`@microsoft/rayfin-*`, latest), rayfin-local, Vitest, React + Vite (from template), AG Grid Community (S3 candidate).

**Spec:** `docs/superpowers/specs/2026-12-06-fabric-mdm-design.md` (§3 constraints, §5 design, §7 spikes, §8 phase 0)

## Global Constraints

- Never run `npx rayfin up`, `npx rayfin dev` or `npm run dev` (they deploy or provision a backend in Fabric). Local backend is **only** `rayfin-local serve`.
- Run rayfin-local from **PowerShell 7 (`pwsh`)**. Windows PowerShell 5.1 may be blocked by Defender ASR. `pwsh` is **not installed** on this machine yet (Task 1).
- Every `@text` field has an explicit `max` ≤ 4000 (no `NVARCHAR(MAX)`).
- Entity PK is the UUID `id`. Business keys are separate unique columns.
- Don't use `ctx.sql` in Functions (unsupported on rayfin-local).
- Licences of added dependencies must be permissive (MIT/Apache-2.0/BSD). The repo goes open source.
- `MDS_Requirements.xlsx` and `.rayfin-local/` stay out of git (already in `.gitignore`).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Direct GraphQL bypass.** A signed-in user calling the data API directly (not via a Function) must not be able to create or update a `Member` they aren't entitled to. The Task 3 tests pin this. It is the whole point of S1.
2. **rayfin-local not running.** The test suite must fail fast with a clear "backend not reachable on :7171" message, not hang or time out per test (Task 2 global setup).
3. **Schema change that loses data.** rayfin-local refuses it. The harness must use `serve --reset` for a clean DB, not silently reuse stale data (Task 2 script).
4. **Decimal precision.** rayfin-local stores decimals as doubles. The S2 seed includes a value `12345678901.23` and asserts it round-trips exactly (Task 4).
5. **Slot overflow.** Writing a 4001-char string to a `txt` slot must be rejected with a validation error, not truncated (Task 4).

---

### Task 1: Toolchain + scaffold

**Files:**
- Create: `app/` (Rayfin Universal App scaffold), `docs/dev-setup.md`
- Modify: `.gitignore`, `README.md`

**Interfaces:**
- Produces: a project at `app/` with Data enabled (`packages/data`) and Functions enabled (`packages/functions`, `auth.type: application`). `rayfin-local serve -C app` reaches `http://localhost:7171` (API) and `http://localhost:5173` (frontend).

- [ ] **Step 1: Install PowerShell 7 and rayfin-local**

Run (PowerShell): `winget install --id Microsoft.PowerShell --source winget`, then in `pwsh`: `irm https://raw.githubusercontent.com/microsoft/rayfin-local/main/install.ps1 | iex`. Open a new `pwsh`.
Expected: `rayfin-local --version` prints a version.
**Ask the user before running the installers.** This downloads and runs software.

- [ ] **Step 2: Scaffold without deploying**

Run in `C:\Fabric_MDM`: `npm create @microsoft/rayfin@latest -- app` (default `blankapp` → Universal App; no `--workspace`, so nothing is bound to Fabric), then `cd app; npm run pack:add -- data-modeling; npx rayfin functions init; npm install`.
Expected: `app/rayfin/rayfin.yml` contains `services.data.enabled: true`, `dialect: mssql`, `services.functions.enabled: true`, `path: packages/functions`.

- [ ] **Step 3: Boot on rayfin-local**

Run: `rayfin-local doctor -C app`, then `rayfin-local serve -C app --reset --seed`.
Expected: banner shows App URL `http://localhost:5173/` and API `http://localhost:7171`. The starter page loads in the browser and the starter entity can be created.

- [ ] **Step 4: Write `docs/dev-setup.md`**

It covers the prerequisites (Node ≥ 20, pwsh, rayfin-local), the exact commands from steps 1–3, the "never `rayfin up` / `npm run dev`" rule, and `--sign-in-as user:<name>` for role testing. Replace `README.md` with a one-paragraph project description that links to the spec and the dev-setup doc.

- [ ] **Step 5: Commit**

```bash
git add app docs/dev-setup.md README.md .gitignore
git commit -m "chore: scaffold Rayfin Universal App for rayfin-local"
```
Check `git status` first: `app/rayfin/.env`, `.rayfin-local/` and `node_modules/` must not be staged. Add them to `.gitignore` if the template didn't.

---

### Task 2: Integration test harness

**Files:**
- Create: `app/packages/tests/package.json`, `app/packages/tests/vitest.config.ts`, `app/packages/tests/src/setup.ts`, `app/packages/tests/src/client.ts`, `app/packages/tests/src/smoke.test.ts`
- Modify: `app/package.json` (workspace + `test:int` script)

**Interfaces:**
- Consumes: running `rayfin-local serve -C app` (Task 1).
- Produces:
  - `signInAs(email: string, password?: string): Promise<RayfinClient>`: a fresh, memory-only client (`authStorage: false`) signed in by email/password on the local backend. It creates the user if missing (rayfin-local auto-creates on first password sign-in). Default password `Test-Passw0rd!`.
  - `API_URL = process.env.RAYFIN_API_URL ?? 'http://localhost:7171'`.
  - npm script `test:int` = `vitest run --root packages/tests`.

- [ ] **Step 1: Write the failing smoke test** (`smoke.test.ts`)

```ts
test('signed-in user can create and read the starter entity', async () => {
  const c = await signInAs('smoke@example.com');
  // use the starter entity created by data-modeling; replace Starter with its generated name
  const created = await c.data.Starter.create({ /* required fields */ });
  const rows = await c.data.Starter.select(['id']).execute();
  expect(rows.map(r => r.id)).toContain(created.id);
});
```

- [ ] **Step 2: Run it, expect failure**

Run: `npm run test:int` (from `app/`). Expected: FAIL, `signInAs` not defined.

- [ ] **Step 3: Implement `client.ts` and `setup.ts`**

`setup.ts` is a Vitest `globalSetup`: `fetch(API_URL)` with a 3 s timeout. If it fails, throw `Error('rayfin-local backend not reachable on ' + API_URL + ' — start it with: rayfin-local serve -C app --reset')`.

- [ ] **Step 4: Run tests: pass. Then stop the backend and rerun: one clear error, no per-test timeouts**

- [ ] **Step 5: Commit** — `test: add rayfin-local integration harness`

---

### Task 3: Spike S1 — privileged writes from Functions *(gate for phase 1)*

**Question:** can a steward's write go **only** through a Function that applies our own `RoleAssignment` rules, with a direct GraphQL write by the same user rejected?

**Files:**
- Create: `app/packages/data/src/spike/SpikeMember.ts`, `app/packages/data/src/spike/SpikeRoleAssignment.ts` (register both in `packages/data/src/index.ts` and `packages/shared/src/index.ts`), function `spikeSaveMember` in `app/packages/functions/src/function_app.ts`, `app/packages/tests/src/spike-s1.test.ts`

**Interfaces:**
- `SpikeMember`: `id`, `code` `@text({max:100})`, `txt01` `@text({max:400, optional:true})`, `scope1` `@text({max:100})`, plus whatever guard field the candidate needs.
- `SpikeRoleAssignment`: `id`, `userEmail` `@text({max:254})`, `role` `@set('steward','readonly')`, `scope1` `@text({max:100, optional:true})`.
- `spikeSaveMember(input: { code: string; txt01: string; scope1: string }) => Promise<{ ok: boolean; error?: string }>`: loads the caller's `SpikeRoleAssignment` via `ctx.getDataClient()`. Writes only if role = steward and the scope matches (or the assignment's scope is null).

- [ ] **Step 1: Write the four tests that define "pass"** (`spike-s1.test.ts`). Seed role assignments through rayfin-local seed data (`serve --reset --seed`, format in rayfin-local `docs/seed-data.md`), not the API, so seeding doesn't depend on the permissions under test: `steward@example.com` = steward, scope1 `EMEA`; `reader@example.com` = readonly.

```ts
test('steward saves in own scope via function', async () => {
  const c = await signInAs('steward@example.com');
  expect(await callFn(c, 'spikeSaveMember', { code: 'C1', txt01: 'x', scope1: 'EMEA' })).toEqual({ ok: true });
});
test('steward blocked outside scope via function', async () => {
  const c = await signInAs('steward@example.com');
  expect((await callFn(c, 'spikeSaveMember', { code: 'C2', txt01: 'x', scope1: 'APAC' })).ok).toBe(false);
});
test('readonly blocked via function', async () => {
  const c = await signInAs('reader@example.com');
  expect((await callFn(c, 'spikeSaveMember', { code: 'C3', txt01: 'x', scope1: 'EMEA' })).ok).toBe(false);
});
test('direct GraphQL create is rejected even for steward', async () => {
  const c = await signInAs('steward@example.com');
  await expect(c.data.SpikeMember.create({ code: 'C4', txt01: 'x', scope1: 'EMEA' })).rejects.toThrow();
});
```
`callFn` = the typed function call the scaffold's starter shows (`packages/functions/src/types.ts`).

- [ ] **Step 2: Try candidates in order, stop at the first that passes all four tests.** Record each attempt's result in the findings doc (Task 6).
  1. **Function-only guard field.** `SpikeMember` has `writeGuard` `@text({max:64})`. `@role('authenticated', ['create','update'], { policy: (_c, item) => item.writeGuard.eq('<value>') , ... })` and `read` excludes `writeGuard`. The Function sets the value from a Function secret. Check whether policies compare an item field to a literal on create, and whether the literal can come from config rather than source code.
  2. **Custom claims** (`services.auth.customClaims` / `udf.authClaims`). Expected unsupported on rayfin-local per its docs. Record "untestable locally", and note what a deployed test would need.
  3. **App identity to the Rayfin DB.** Expected impossible per the Learn docs (`getDataClient` always uses the caller's token). Confirm quickly and record.

- [ ] **Step 3: Decide.** If a candidate passes, state its exact pattern. If none does, write down that per the spec §7 gate, member storage moves to Approach B for phase 1, and **stop and tell the user before Task 6**.

- [ ] **Step 4: Commit** — `spike(s1): function-gated writes on rayfin-local`

---

> **Revision 2026-12-06 (after Task 3):** S1 failed, and the user chose **Approach B** (real tables in a separate SQL DB, Functions as the only path; spec §5 rewritten). The original Tasks 4–5 (slot store, grid on Rayfin data) are replaced by Tasks 4b, 5b and 5c below. Global constraints still apply. In addition:
> - The MDM DB is reached only from Functions via `mssql` (MIT). Local: SQL Server 2022 Developer on this machine, SQL auth, connection string in the local secret `MDM_SQL_CONNECTION` (`rayfin-local secret set`). Never commit it.
> - All SQL is parameterized. Identifiers come only from validated metadata (`^[A-Za-z][A-Za-z0-9_]{0,63}$`) and are bracket-quoted.

### Task 4b: Local SQL Server + Spike S1b — Functions as the only path

**Files:**
- Create: `app/packages/functions/src/db.ts`, `app/packages/functions/src/spike/s1b.ts` (registered from `function_app.ts`), `app/sql/spike/s1b.sql`, `app/packages/tests/src/spike-s1b.test.ts`, `app/packages/tests/src/sql.ts`
- Modify: `app/packages/functions/package.json` (add `mssql`), `docs/dev-setup.md`, `app/rayfin/rayfin.yml` (secret declaration via `npx rayfin secret set MDM_SQL_CONNECTION` is **local only**: if the CLI wants a Fabric login, declare it by hand under the functions secrets list and record a ruling)

**Interfaces:**
- Produces:
  - `getPool(ctx: RayfinContext<any, AudienceType.Sql>): Promise<sql.ConnectionPool>`: uses `ctx.Secrets.MDM_SQL_CONNECTION` when set (local), otherwise an Entra access token from `ctx.Tokens.Sql` + `MDM_SQL_SERVER` / `MDM_SQL_DATABASE` (deployed; compile-checked only in phase 0). Caches one pool per process.
  - `loadCaller(pool, email: string): Promise<CallerRoles>`, where `CallerRoles = { assignments: { role: Role; modelCode: string | null; entityCode: string | null; scope1: string | null; scope2: string | null; scope3: string | null }[] }`.
  - Function `spikeS1bSave(code: string, name: string, scope1: string) => { ok: boolean; error?: string }`
  - Test helper `sqlAdmin(): Promise<sql.ConnectionPool>` (tests only; reads `MDM_SQL_CONNECTION` from env, for seeding).

- [ ] **Step 1: Install SQL Server 2022 Developer.** **Ask the user first** (machine-wide install, needs admin). `winget install --id Microsoft.SQLServer.2022.Developer --source winget`. Then enable mixed-mode auth and TCP 1433 and restart the service (registry + `sqlcmd -E`). Create DB `mdm_dev` and login `mdm_app` with a generated password, stored in `.rayfin-local` secrets and `app/packages/tests/.env.local` (git-ignored).
Expected: `sqlcmd -S localhost,1433 -U mdm_app -P *** -d mdm_dev -Q "select 1"` returns 1.
- [ ] **Step 2: Write tests** (`spike-s1b.test.ts`). Seed via `sqlAdmin()`: table `spike.Customer(id uniqueidentifier PK default newid(), code nvarchar(100) unique, name nvarchar(200), scope1 nvarchar(100))`, plus `mdm.RoleAssignment` rows steward@example.com = steward/EMEA and reader@example.com = readonly.
  - `steward saves in own scope via function` → `{ ok: true }` and the row exists in SQL
  - `steward blocked outside scope via function` → `ok: false`, no row
  - `readonly blocked via function` → `ok: false`, no row
  - `no Rayfin data path exists`: the app's GraphQL schema exposes no `Customer` / `RoleAssignment` entity (a query for it throws)
  - `injection is inert`: code `x'); drop table spike.Customer;--` is saved literally and the table still exists
- [ ] **Step 3: Run, expect failures** (function not defined).
- [ ] **Step 4: Implement** `db.ts`, `loadCaller`, `spikeS1bSave` (parameterized `INSERT`, check assignments first).
- [ ] **Step 5: Run.** Expected: all pass. Restart `rayfin-local serve` after function changes (no hot reload).
- [ ] **Step 6: Commit** — `spike(s1b): functions as only path to local SQL Server`

### Task 5b: Spike S2b — runtime DDL + query layer

**Files:**
- Create: `app/packages/functions/src/spike/ddl.ts`, `app/packages/functions/src/spike/query.ts`, `app/packages/tests/src/spike-s2b.test.ts`

**Interfaces:**
- `createEntityTable(pool, model: string, entity: string, attrs: AttrDef[]): Promise<void>` and `addAttribute(pool, model, entity, attr: AttrDef): Promise<void>`, where `AttrDef = { code: string; type: 'text'|'int'|'decimal'|'date'|'bool'; length?: number; precision?: number; scale?: number; mandatory: boolean }`.
- `buildSelect(model, entity, readable: string[], req: QueryRequest, scope: ScopeFilter[]): { text: string; params: Record<string, unknown> }`, where `QueryRequest = { filters: { field: string; op: 'eq'|'ne'|'lt'|'le'|'gt'|'ge'|'contains'|'startsWith'|'in'|'isNull'; value?: unknown }[]; orderBy: { field: string; dir: 'asc'|'desc' }[]; pageSize: number; after?: string }`. `pageSize` is capped at 500. The cursor is keyset on (orderBy…, id), base64 JSON.

- [ ] **Step 1: Unit tests for `buildSelect`** (pure, no DB): rejects an unknown field, rejects a non-readable field, rejects identifier `a]; drop table x;--`, caps pageSize at 500, always emits a scope predicate when scope is non-empty, produces only `@p0..@pn` parameters (no literal values in the text).
- [ ] **Step 2: Integration tests:** create `s2b.Customer` with 40 attributes, insert 100 000 rows (bulk via `mssql` table bulk), `addAttribute` on the populated table, then query filter `status eq 'active' and txt05 startsWith 'A'`, order by `txt02`, page 50, then page 2 via cursor: each < 2000 ms. A decimal `12345678901.23` round-trips exactly.
- [ ] **Step 3: Run (fail) → implement → run (pass).** Record timings in the findings.
- [ ] **Step 4: Commit** — `spike(s2b): runtime DDL and typed query layer`

### Task 5c: Spike S3 — grid fit through Functions

**Files:**
- Create: `app/packages/frontend/src/spike/GridSpike.tsx` (route `/spike/grid`), function `spikeQuery(req: QueryRequest)` + `spikeSaveBatch(rows: {code: string; values: Record<string, unknown>}[])`, `app/packages/tests/src/spike-s3.test.ts`

- [ ] **Step 1: Test** `saves 500 edited rows in one batch under 5s` via `spikeSaveBatch`.
- [ ] **Step 2: Build the page:** AG Grid Community, server-side paging via `spikeQuery` (50/page), 10 editable columns, batch Save + Ctrl+S, Esc cancels.
- [ ] **Step 3: Manual check** at `http://localhost:5173/spike/grid`: edit, paste a 3×3 block from Excel, save, reload, values persisted. Record serious axe violations.
- [ ] **Step 4: Commit** — `spike(s3): AG Grid through functions`

### Task 6: Findings + phase 1 go/no-go

**Files:**
- Create: `docs/superpowers/specs/2026-12-XX-phase0-findings.md`
- Modify: `docs/superpowers/specs/2026-12-06-fabric-mdm-design.md` (§5.3 and §7 updated with the decided S1 pattern. §6 ratings for B-07/B-08/B-20..23 adjusted)

- [ ] **Step 1: Write the findings**: per spike, the question, what was tried, the measured result, and the decision. Include rayfin-local vs Fabric differences we hit.
- [ ] **Step 2: Delete spike code that phase 1 will not keep** (`spike/` folders, `Spike*` entities and registrations, `spike*` functions, `spike-*.test.ts`, `app/sql/spike`). Keep the harness, `db.ts` and `smoke.test.ts`, and keep the tests green.
- [ ] **Step 3: Run** `npm run test:int` against `rayfin-local serve -C app --reset`. Expected: all remaining tests pass.
- [ ] **Step 4: Commit** — `docs: phase 0 findings and decisions`
- [ ] **Step 5: Hand back to the user** with the go/no-go and a request to write the phase 1 plan.
