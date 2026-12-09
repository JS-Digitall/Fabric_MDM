# Fabric MDM — Design

Date: 2026-12-06 · Status: revised after S1 — Approach B (2026-12-06)

## 1. Intent

Build a **master data management (MDM) app that runs as a Microsoft Fabric App** (Rayfin SDK), in the spirit of SQL Server Master Data Services.

- **Reusable product, not a one-off.** Several clients will run it, and it will be open-sourced at some point. Every client-specific thing (models, entities, attributes, roles, rules) is **configuration data entered in the app**, never code.
- The first client's requirements (`MDS_Requirements.xlsx`, 32 items) are the reference requirement set and the acceptance yardstick.
- **Test locally first.** All development and testing runs on **rayfin-local** (local Rayfin backend, SQLite). Nothing connects to a real Fabric workspace until it is judged safe.

## 2. Goals, non-goals, anti-goals

**Goals**
- Admins create models → entities → attributes at runtime, with no redeploy (B-01..B-04).
- Stewards maintain members (records) with lifecycle, search, bulk grid editing, approval workflow, history and rollback.
- Fine-grained security: role, entity, attribute and row scope (B-20..B-23).
- Approved data reaches Lakehouse/Warehouse tables for downstream analytics (B-26).

**Non-goals (for now)**
- Business-rule engine beyond mandatory, default, type and length validation.
- Hierarchy editor beyond what reference/parent attributes give (B-10 mentions hierarchy export, so parent-child attributes are in; MDS-style explicit hierarchies are out).
- Multi-tenant hosting. Each client deploys its own Fabric App item in its own workspace.
- Sign-in other than Fabric SSO (Rayfin doesn't support it after deployment).

**Anti-goals (a failure even if it "works")**
- Any client-specific code path or hard-coded entity.
- Security that is enforced only in the UI. Every check happens server-side.
- Physical deletion of master data (B-06 demands lifecycle states instead).
- Features that can only be tested against real Fabric. If something can't run on rayfin-local, it is isolated and flagged.

## 2a. Decisions confirmed with the product owner (2026-12-06)
- ~~Approach A~~ (generic slot store), superseded below.
- **Approvals:** each entity is set to *direct edit* or *approval required*. With approval required, edits wait in a change request and `Member` holds only approved values. Read-only users and downstream consumers never see pending edits. **No one approves their own request.**
- **B-31:** one-way promotion of configuration (and optionally reference data) dev → test → prod.
- **B-32:** outside systems write back through the API, using the normal validation and approval path.
- **Row scope:** up to 3 dimensions per entity, each tied to a reference attribute.
- **Volumes:** no hard numbers given. Spike S2b tests 100k members per entity. (The slot caps discussed for A no longer apply under B.)
- **Approach B** replaces A after spike S1 failed (2026-12-06).

## 3. Constraints (verified against docs, 2026-12-06)

| Constraint | Source | Consequence |
|---|---|---|
| Rayfin builds the DB schema from TypeScript `@entity` classes at deploy time | Learn: *Define data models* | Runtime entities can't be Rayfin entities. They are real tables in a separate SQL DB, created by DDL (→ Approach B) |
| `@role` policies support only `claims.X.eq(item.Y)` with `and`/`or`; claims are `sub`, `email`, `role` and optional custom claims | Learn: *Define data permissions* | Policies can't look up role-assignment tables. Fine-grained security must run in Functions |
| Custom claims via `udf.authClaims` / dynamic claims are **not supported on rayfin-local** | rayfin-local `differences.md` | Can't rely on claim-based roles locally |
| `ctx.getDataClient()` in Functions uses the **caller's** identity and permissions | Learn: *Functions — application authentication* | Unresolved: how a Function does a write the caller can't do directly (see §7, spike S1) |
| `ctx.sql` (SDK 2.0) is not supported on rayfin-local | rayfin-local | Don't use `ctx.sql` |
| Text without `max` → `NVARCHAR(MAX)` → breaks GraphQL metadata | Learn: *Troubleshooting* | Applies only to any Rayfin entities we keep. MDM tables are our own DDL |
| No standalone `count()`. `totalCount` is not populated | Learn: *Read/write data* | Paging shows "next/prev", or counts come from an aggregate |
| Many-to-many not supported. PK is always UUID `id` | Learn | Join entities. Business keys are separate unique columns |
| Functions: 240 s timeout, ~4 MB payload, 30-day invocation logs | Learn: *Functions limits* | Import and publish run in chunks. Observability is limited |
| SQL/Warehouse/Lakehouse connectors on rayfin-local hit **real** Fabric items | rayfin-local | Publication (B-26) can't be tested purely locally |
| rayfin-local: SQLite, decimals stored as doubles (lose cents above ~10^13), SQLite collation | rayfin-local | Local tests are not byte-exact with Fabric (MSSQL). A Fabric dev-workspace test phase is required before go-live |
| rayfin-local on Windows: Defender ASR may block it from PowerShell 5.1 → use PowerShell 7 | rayfin-local | Dev setup note |

## 4. Approaches considered

| | A. Generic slot store in the app DB (first pick, failed S1) | B. Real tables in a separate Fabric SQL DB **(chosen)** | C. Codegen + redeploy per client |
|---|---|---|---|
| Runtime entities | Yes (metadata maps attribute → typed slot column) | Yes (DDL from Functions) | No (needs a developer deploy) |
| Uses Rayfin as designed | Yes: generated GraphQL, paging, filters | Mostly bypassed. All data goes through custom Functions | Yes |
| Testable on rayfin-local | Fully, except publication | Needs our own SQL Server in Docker next to it | Yes |
| Publication (B-26) | Needs a de-slot / pivot step | Nearly free via OneLake mirroring | Easy |
| Limits | Fixed slot count per type per entity, text ≤ 4000 | Function timeouts and payload limits on every read | — |

**First pick: A** (2026-12-06). **Revised to B after spike S1 failed** (user decision, 2026-12-06, see `2026-12-06-phase0-findings` in the ledger and §7). Rayfin's data policies can't route writes through our own role checks: policies are equality-only, a Function's data client always acts as the caller, and custom claims are scalar, capped at 8 and unsupported on rayfin-local. Without that, A can't meet B-20..23 (Must Have). C stays dropped.

## 5. Design (Approach B)

### 5.1 Stack
- Rayfin **Universal App** (`app/`): React + Vite frontend (`packages/frontend`), Functions (`packages/functions`), tests (`packages/tests`). Rayfin provides **hosting, Entra sign-in and the Functions runtime**. Rayfin's own data service is not used for MDM data.
- **MDM database: one SQL Server database.** Deployed, a **Fabric SQL database** in the same workspace. Locally, **SQL Server Express or Developer edition** on this machine. Same T-SQL on both.
- Functions reach the DB with the `mssql` npm package (tedious, MIT). Deployed, they use an Entra token from `ctx.Tokens.Sql` (the app identity). Locally, they use a SQL-auth connection string from a local secret (`MDM_SQL_CONNECTION`). The code is the same apart from a single connection factory.
- Local run: `rayfin-local serve` (auth + functions + frontend) plus the local SQL Server. **Nothing touches Fabric.**
- Deployment later: `npx rayfin up --workspace <dev>` and then `<prod>`, plus a schema bootstrap of the Fabric SQL DB (B-30).

### 5.2 Database layout
Schema `mdm` holds the system tables, created by our versioned migration scripts:
- Metadata: `mdm.Model` (code, name, description, owners → B-15), `mdm.Entity` (model, code, name, isReference → B-05, owners, `editMode` ∈ direct|approval, `scopeAttr1..3` → up to 3 row-scope dimensions), `mdm.Attribute` (entity, code, name, dataType ∈ text|int|decimal|date|bool|reference, length, precision, scale, mandatory, defaultValue, displayOrder, displayWidth, isSensitive, referenceEntity).
- Security: `mdm.RoleAssignment` (userEmail, role ∈ administrator|steward|requestor|approver|readonly, model/entity or null = all, scope1..3 or null = all. All scopes set on one assignment apply together, and several assignments add up). `mdm.AttributePermission` (attribute, role, access ∈ none|read|write).
- Workflow: `mdm.ChangeRequest`, `mdm.ChangeRequestItem` (proposed values as JSON), `mdm.Comment`. Evidence files go in Rayfin storage (B-17).
- History: `mdm.MemberHistory` (entity, memberCode, version, values JSON snapshot, changedBy, changedAt, channel ∈ ui|grid|import|api|rollback, changeRequest). This one table serves B-13, B-14 and B-16.
- Duplicate rules: `mdm.DuplicateRule` (entity, name, fields JSON of field + method + threshold; B-11, phase 4b).
- Releases & ops: `mdm.Release`, `mdm.ImportJob`, `mdm.PublishJob`, `mdm.RetentionPolicy`, `mdm.SyncPackage`.

**Each model is its own SQL schema, and each entity is a real table** (`[<model>].[<entity>]`, as the B-01/B-02 analogy asks), created and altered by DDL that Functions generate from metadata:
- Fixed columns: `id` (uniqueidentifier PK), `code` (business key, unique), `name`, `status` ∈ draft|active|inactive|blocked|retired (B-06), `scope1..3` (copied from the entity's scope attributes on every save), `version` (rowversion/int for optimistic concurrency), `modifiedBy`, `modifiedAt`.
- One typed column per attribute (`nvarchar(n)`, `decimal(p,s)`, `int`, `date`/`datetime2`, `bit`, `uniqueidentifier` FK for references). Attribute counts and text lengths are limited only by SQL Server.
- DDL is generated only from validated metadata. Identifiers are checked against `^[A-Za-z][A-Za-z0-9_]{0,63}$` and bracket-quoted, and values are always parameterized. Destructive changes (dropping or retyping a column with data) need an explicit admin confirm and write a history entry first.

### 5.3 Security enforcement
- **The MDM database is reachable only by the Functions' app identity.** End users get no permission on the Fabric SQL DB item. Every read and write goes through a Function.
- Every Function: resolve the caller from host-verified `ctx.user.id` / email → load their `mdm.RoleAssignment` + `mdm.AttributePermission` → check entity access → build a parameterized query with row-scope predicates → return only permitted columns. Writes validate against metadata, write the entity row + `mdm.MemberHistory` in one transaction, and enforce the approval mode (no self-approval).
- Reads: Functions accept a small, typed filter/sort/page request (field, operator ∈ eq|ne|lt|le|gt|ge|contains|startsWith|in|isNull, value, plus orderBy, page size ≤ 500 and a keyset cursor) and translate it to parameterized SQL. Field names are only accepted if they exist in metadata and are readable by the caller. **We build this query layer ourselves.** It is the main cost of B.
- **Risk:** deployed Functions' app identity is currently the Fabric App item's owner (Learn: *Functions*). The owner can therefore reach the DB directly. That is acceptable, since the owner is the administrator, but it is documented in ops docs and re-checked if Microsoft changes the identity model.
- **Cross-environment identity** *(builder call)*: members are identified by `entity.code + member.code`, never by `id`. Metadata is always synced before data.

### 5.4 Grid and UI
- Excel-like grid (B-08): AG Grid Community (MIT), server-side paging through the read Function. Keyboard support and accessible errors (B-29).
- Screens: Model/Entity/Attribute designer (admin), Member grid + detail with history tab, Change request inbox (approver), Import wizard (map → preview → validate → commit), Admin: roles and scopes, retention, sync.

### 5.5 Integration
- Read/write APIs (B-24/25): the Functions' REST endpoints (Entra-secured). No separate API service.
- Publication (B-26): **Fabric SQL DB mirrors to OneLake automatically**, so entity tables are queryable in Fabric without our own export. *(Phase 5b, as built:)* publishing a release copies the entity's active members, without sensitive attributes, into the SQL table `[pub].[<model>_<entity>]` keyed by (release number, code); `mdm.Release` lists the releases. Mirroring carries `pub` to OneLake, and the schema shortcut `mdm_pub` shows it in the Lakehouse `mdm_publication`. These are tables, not views: mirroring does not carry views. Verified on a Fabric dev workspace only.
- Write-back / feedback loop (B-32): inbound changes from downstream go through the same save / change-request Functions (channel = api), never straight into tables.

## 6. Requirement feasibility

🟢 straightforward on Rayfin · 🟡 feasible with caveats · 🔴 not feasible as stated

| ID | Req | Rating | Notes |
|---|---|---|---|
| B-01..03 | Models, entities, attributes | 🟢 | Model = SQL schema, entity = real table, attribute = column. Generated DDL |
| B-04 | Mandatory/default/nullable | 🟢 | Validated in Functions from metadata |
| B-05 | Reference data | 🟢 | Entities flagged `isReference`, FK columns |
| B-06 | Lifecycle | 🟢 | `status` field, no deletes |
| B-07 | Search/filter/sort/page | 🟢 | Typed filter → parameterized SQL (proven S2b: 100k rows, page < 1.2 s without indexes) |
| B-08 | Bulk grid edit | 🟢 | AG Grid Community + batch save Function (S3: 500 rows 628 ms). Range paste needs our own handler (Enterprise feature) |
| B-09 | Excel/CSV import | 🟡 | Client-side parse, chunked commits (4 MB / 240 s limits) |
| B-10 | Export | 🟢 | Client-side generation from paged reads |
| B-11 | Duplicate detection | 🟡 | Configurable exact/normalized/fuzzy rules in a Function. Fuzzy over large entities is slow |
| B-12 | Draft & published versions | 🟡 | Change requests = drafts. Releases = published points in time. Not MDS-style full version copies |
| B-13 | Historical versions | 🟢 | `MemberHistory` |
| B-14 | Rollback | 🟢 | Per member or per release, applied as a new change |
| B-15 | Ownership metadata | 🟢 | |
| B-16 | Audit trail | 🟢 | Snapshot diffs. Channel recorded |
| B-17 | Comments & evidence | 🟢 | Rayfin storage (25 MiB/file locally) |
| B-18 | Retention | 🟡 | Per-category policies (history, closed change requests, security log; 30 to 36500 days, default keep forever) and `applyRetention` with a dry run (phase 6). Started from the ops CLI; scheduling it is the operator's (Rayfin has no scheduler) |
| B-19 | Entra ID SSO | 🟢 | Fabric SSO when deployed. Locally simulated users |
| B-20..23 | RBAC, entity, attribute, row security | 🟢 | Functions are the only path to the DB (app identity). Row scope: up to 3 dimensions. Proven in spike S1b |
| B-24/25 | Read/write APIs | 🟢 | Function REST endpoints. External callers need a delegated user Entra token (`Item.Execute.All`; no service principals) and Fabric item permission. Documented in `docs/api.md` (phase 4c). Entra exchange verified on a real Fabric deploy (phase 5a) |
| B-26 | Publish to Lakehouse/Warehouse | 🟢 | Release tables `pub.<model>_<entity>` in the SQL DB → OneLake mirroring → Lakehouse schema shortcut `mdm_pub`. Verified on Fabric dev (phase 5b) |
| B-27 | Availability & recovery | 🟡 | Mostly Fabric platform. Documented RPO about 10 min, RTO estimate, restore runbook and export-based backup in `docs/operations.md` (phase 6) |
| B-28 | Observability | 🟡 | App telemetry through `rayfin telemetry query`, plus history, security log, change requests and releases; sample queries in `docs/operations.md` (phase 6). Alerts need Application Insights access we don't have |
| B-29 | Accessibility | 🟢 | Design discipline, axe checks in tests |
| B-30 | Environment separation | 🟢 | One workspace per environment, `rayfin up --workspace-id <id>` each, own SQL DB, Lakehouse and secrets. Procedure in `docs/deploy.md`; dev deployed (phase 5a) |
| B-31 | Data sync between environments | 🟢 | Confirmed: one-way promotion dev → test → prod of configuration and optionally reference data, as an export/import package keyed by codes. Built in phase 6 as `npm run ops -- config export/import` (dry run by default, additive). Roles and owners stay per environment; field rules are promoted |
| B-32 | Feedback loop / write-back | 🟢 | Confirmed: outside systems send changes in through the write API. Same validation and approval path as UI edits (channel = api) |

No requirement is 🔴 today. S1 failing would turn B-20..23 red as designed.

## 7. Spikes (phase 0, throwaway)

- **S1 — privileged writes via Rayfin data policies: FAILED (2026-12-06).** Guard field: an excluded field disappears from the write schema. Custom claims: scalar, max 8, eq-only, unsupported locally. App identity on the Rayfin DB: not offered. → Approach B.
- **S1b — Functions as the only path to a SQL DB: PASSED.** On rayfin-local + local SQL Server: a steward saves in their own scope via a Function, is blocked outside it, a read-only user is blocked, and a test user has no direct credential to the DB. Also: the connection factory switches between connection string (local) and `ctx.Tokens.Sql` (deployed, compile-checked only).
- **S2b — runtime DDL + query layer: PASSED.** Create an entity table from metadata, add a column to a table holding data, run the typed filter → SQL translation with 100k rows: filter + sort + keyset page < 2 s. Identifier injection attempts are rejected.
- **S3 — grid fit: PASSED** (paste gap noted). AG Grid Community, server-side paging through the read Function, batch save of 500 rows.

Results and carry-overs: [2026-12-06-phase0-findings.md](2026-12-06-phase0-findings.md).

## 8. Roadmap

| Phase | Scope | Exit criterion |
|---|---|---|
| 0. Foundations | rayfin-local + local SQL Server, scaffold, test harness, spikes S1 (done, failed), S1b, S2b, S3 | Spike results written down. Security and query layer proven |
| 1. Metadata & members | B-01..07, B-16 (audit via history), B-29 baseline | Admin builds a "Customer" entity in the UI. Steward creates, searches and retires members. All on rayfin-local |
| 2. Security | B-19..23, B-15 | Automated tests prove each role, entity, attribute and row-scope rule server-side |
| 3. Stewardship | B-08, B-12..14, B-17 | Grid bulk edit → change request → approve → history → rollback |
| 4. Data in/out | B-09..11, B-24/25, B-32 | Import wizard, export, duplicate rules, documented API. 4a (import/export), 4b (duplicate rules) and 4c (API, `docs/api.md`) shipped |
| 5. Fabric dev workspace | First real deploy (`rayfin up --workspace dev`), B-26 publication, B-30 | Same test suite green on Fabric. Publication tables visible in the Lakehouse |
| 6. Operations & OSS readiness | B-18, B-27, B-28, B-31, docs, licence, sample config | A second "client" can be configured from docs alone. Shipped: readable refusals on Fabric, retention, ops CLI with configuration promotion, sample model, `docs/operations.md`, `docs/new-client.md`, MIT licence, CONTRIBUTING and SECURITY ([phase 6 spec](2026-12-09-phase6-ops-oss-design.md)) |

## 8a. Calls made for later phases *(builder calls, revisit in phase 5)*
- Publication (B-26): Lakehouse Delta tables, one table per entity, named `<model>_<entity>`, columns from attribute codes. A full snapshot per published release, active members only, triggered by publishing a release. Releases are immutable once published. *(Revisited in phase 5b: kept. All releases share one table with a `releaseNumber` column; the tables are SQL tables mirrored to OneLake, not views; they appear in the Lakehouse under the schema `mdm_pub`.)*
- Hierarchies (B-10, B-24): parent-reference attributes only (recursive parent-child). Ordered, multi-level MDS-style explicit hierarchies stay out of scope until a client asks.

## 9. Left to the builder
- Migration tooling for the `mdm` schema (plain numbered `.sql` files are fine).
- Grid, import (CSV/XLSX parser) and UI component libraries (must be permissive OSS licences).
- Function boundaries and naming, test framework, repo layout inside the template.

## 10. Repo hygiene
- `MDS_Requirements.xlsx` is client material. Keep it **out of git** (the repo goes open source). Store requirements in neutral form in `docs/requirements.md` instead.
