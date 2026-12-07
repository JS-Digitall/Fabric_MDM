# Phase 0 — Findings & go/no-go

Date: 2026-12-06 · Branch `phase0-foundations` · Design: [2026-12-06-fabric-mdm-design.md](2026-12-06-fabric-mdm-design.md)

## Verdict: **GO for phase 1 on Approach B** (real tables in a separate SQL DB, Functions as the only path)

## Environment
- rayfin-local 0.3.4 (supports SDK 1.36 / 2.0). The scaffold uses SDK **2.1.0**, which `doctor` warns about. No mismatch hit so far.
- SQL Server 2025 Developer (17.0.1000.7) locally. The winget 2022 package's installer is retired.
- Template: `npm create @microsoft/rayfin@latest -- app -t blankapp` (non-interactive runs need `-t`).

## S1 — writes gated by Rayfin data policies → **FAILED**
| Candidate | Result |
|---|---|
| Guard field only the Function knows | Fails. A field excluded from read disappears from the GraphQL *input* type, so nobody, including the Function, can set it |
| Custom claims (`udf.authClaims`) | The intended mechanism, but scalar only, max 8, eq-only policies, DB lookup needs provider `ctx.sql` (platform-gated), and **unsupported on rayfin-local** |
| App identity on the Rayfin DB | `ctx.getDataClient()` always uses the caller's token. `ctx.sql` bypasses policies but fails (`SqlDialectNotSupported`) and is unavailable locally |
| Function signs in as service identity (`signInWithEntraToken`) | Needs a delegated user token and an HTTPS base. Untestable locally. Relies on "app identity = item owner" |

→ User decision: switch to Approach B.

## S1b — Functions as the only path to SQL Server → **PASSED**
- Steward saves in scope ✔. Blocked out of scope ✔. Read-only blocked ✔. No Rayfin data path to MDM tables ✔. SQL injection stored literally ✔.
- Caller identity: `ctx.getClaims().email` (host-verified). `ctx.user` only has `id`.
- Connection: local SQL-auth string via env `MDM_SQL_CONNECTION` on the `rayfin-local serve` process. Deployed: `ctx.Tokens.Sql` + `MDM_SQL_SERVER` / `MDM_SQL_DATABASE` (compile-checked only).

## S2b — runtime DDL + query layer → **PASSED**
- 100 000 rows, 40 attributes, **no indexes**: filter (status + startsWith + row scope) + sort + keyset page 1 **1114 ms**, page 2 **469 ms** (target < 2 s).
- Decimal `12345678901.23` stored exactly via a typed bulk insert and read back as text. **Not yet proven through the app's read/write path** (see carry-over 11). Hostile identifiers and values rejected or parameterized; DDL metadata (type, length, precision/scale) and reserved schema names validated at runtime (pure tests in `query.test.ts`).
- Adding an optional column to a populated table works. A mandatory column on a populated table is refused.

## S3 — grid through Functions → **PASSED with one gap**
- AG Grid Community 34 (MIT): paged reads via Function (scope-filtered), edit, Ctrl+S batch save, reload persisted, keyset Next page.
- Batch save: 500 rows **628 ms** (row-by-row UPDATE in one transaction). 4 rows from the browser in 78 ms.
- **Gap:** range/clipboard paste is AG Grid *Enterprise*. A ~15-line TSV paste handler worked for a 3×3 block (synthetic clipboard). Quoted Excel cells with embedded tabs or newlines are untested.

## Carry into phase 1
*Status after phase 1 (2026-12-06): ✅ done · ⏭ deferred, with the phase that owns it.*

1. **Indexes:** create indexes for filterable/sortable attributes (page 1 had little headroom at 100k rows).
 — ✅ partly: `status` and reference columns are indexed. ⏭ Other filterable attributes → phase 4 (measure with imported volumes).
2. **Keyset NULLs:** current seek predicate assumes non-NULL sort columns (`shortcut` in `query.ts`).
 — ✅ NULL-safe keyset (`query.int.test.ts`).
3. **Mandatory attribute on populated table:** offer a default-value backfill.
 — ✅ default-value backfill in `addAttribute`.
4. **Least privilege:** `mdm_app` is `db_owner` locally. Split DDL (admin Functions) from DML.
 — ✅ phase 2: `app/packages/functions/src/app-grants.ts` and the phase 2 security spec.
5. **Secrets:** declare `MDM_SQL_CONNECTION` properly in `rayfin.yml` before first deploy. The env-var path is local-only.
 — ⏭ phase 5 (first deploy).
6. **Token refresh** for the deployed SQL pool (`shortcut` in `db.ts`).
 — ⏭ phase 5.
7. **Typed functions client** in the frontend (`AppFunctionsSchema`).
 — ✅ `functionsService<MdmFunctionsSchema>()`.
8. **Accessibility:** axe via Playwright. Not run in phase 0.
 — ✅ partly: axe runs in component tests (jsdom, no colour-contrast check). ⏭ Browser-level axe → phase 6.
9. **Paste:** robust TSV/Excel parsing (quoted cells), or evaluate a grid with native paste if this grows.
 — ✅ phase 3a (grid bulk edit): own TSV parser (quoted cells with tabs and newlines), pasted from the focused cell over editable columns.
10. **Owner risk:** deployed Functions run as the Fabric App item's owner, who can therefore reach the DB directly. Document in ops.
 — ⏭ phase 6 (ops docs).
11. **Typed parameters:** `buildSelect` params are untyped, so mssql sends non-integer numbers as `float`. Return a SQL type per parameter from `AttrDef` (`Decimal(p,s)`, `NVarChar(n)`, `DateTime2(3)`) and read decimals as strings. Needed before decimals > 15 significant digits are trustworthy.
 — ✅ typed `ParamBag`; 38-digit decimals round-trip through the save Function.
12. **Regression tests through the real save Function:** too-long text is rejected (not truncated), high-precision decimal round-trips, and no Rayfin GraphQL path reaches MDM tables.
 — ✅ `members.int.test.ts`.
13. **Scope by model/entity/role:** `ScopeGroup[]` carries no model or entity. Build groups only from assignments matching the model, entity and operation's role; `{}` (unrestricted) only from an explicitly all-null assignment for that model/entity.
 — ✅ `scopeFor` (`authz.test.ts`).
14. **Write path:** check scope against the stored row *and* the row after the change; write entity row and history in one transaction.
 — ✅ scope checked before and after; row and history in one transaction.
