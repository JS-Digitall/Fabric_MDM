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

### Task 4: Spike S2 — slot-store performance

**Files:**
- Create: `app/packages/data/src/spike/SpikeSlotMember.ts` (60 `txt` `@text({max:400, optional:true})`, 30 `num` `@decimal({optional:true})`, 20 `int`, 20 `dt`, 20 `bool`, 30 `ref` `@text({max:36, optional:true})`, plus `entityCode` `@text({max:100})`, `code` `@text({max:100})`, `status` `@set('draft','active','inactive','blocked','retired')`, `scope1..3` `@text({max:100, optional:true})`), `app/packages/tests/src/spike-s2.test.ts`, `spikes/s2-seed.ts`

**Interfaces:**
- `seedSlotMembers(client, count: number, entityCode: string): Promise<void>`: batched creates, 500 per batch.

- [ ] **Step 1: Write tests**
  - `round-trips decimal 12345678901.23 exactly` (expect the equality to hold. If it fails, record it as a rayfin-local-only limitation, since Fabric uses MSSQL DECIMAL).
  - `rejects 4001-char txt01` (create throws).
  - `filters+sorts+pages 100k rows under 2s`: after seeding 100 000 rows, `select` 30 columns, filter `entityCode eq 'CUST' and status eq 'active' and txt05 startsWith 'A'`, order by `txt02`, `first(50)`, then fetch page 2 via cursor. Assert each page < 2000 ms.
- [ ] **Step 2: Run, seed, measure.** Record seed time, query times and DB size (`.rayfin-local/db.sqlite`) in the findings.
- [ ] **Step 3: Commit** — `spike(s2): slot store at 100k rows`

---

### Task 5: Spike S3 — grid fit

**Files:**
- Create: `app/packages/frontend/src/spike/GridSpike.tsx` (route `/spike/grid`), `app/packages/tests/src/spike-s3.test.ts`

**Interfaces:**
- Consumes: `SpikeSlotMember` (Task 4), `signInAs` (Task 2).

- [ ] **Step 1: Build the page.** AG Grid Community (MIT) with server-side-style paging through the Rayfin client: 50 rows per page, 10 editable columns, cell edits collected and saved in one batch with a "Save" button. Keyboard: arrow keys, Enter to edit, Esc to cancel, Ctrl+S to save.
- [ ] **Step 2: Write the test for the save path** — `saves 500 edited rows in one batch under 5s` (call the same batch-save helper the page uses).
- [ ] **Step 3: Manual check in the browser** at `http://localhost:5173/spike/grid`: edit, paste a 3×3 block from Excel, Save, reload, and confirm the values persisted. Run axe (browser devtools or `@axe-core/playwright`) and record serious violations.
- [ ] **Step 4: Commit** — `spike(s3): AG Grid Community fit`

---

### Task 6: Findings + phase 1 go/no-go

**Files:**
- Create: `docs/superpowers/specs/2026-12-XX-phase0-findings.md`
- Modify: `docs/superpowers/specs/2026-12-06-fabric-mdm-design.md` (§5.3 and §7 updated with the decided S1 pattern. §6 ratings for B-07/B-08/B-20..23 adjusted)

- [ ] **Step 1: Write the findings**: per spike, the question, what was tried, the measured result, and the decision. Include rayfin-local vs Fabric differences we hit.
- [ ] **Step 2: Delete spike code that phase 1 won't keep** (`spike/` folders, `Spike*` entities and their registrations, `spikeSaveMember`, `spike-*.test.ts`). Keep the harness, and keep `smoke.test.ts` green.
- [ ] **Step 3: Run** `npm run test:int` against `rayfin-local serve -C app --reset`. Expected: all remaining tests pass.
- [ ] **Step 4: Commit** — `docs: phase 0 findings and decisions`
- [ ] **Step 5: Hand back to the user** with the go/no-go and a request to write the phase 1 plan.
