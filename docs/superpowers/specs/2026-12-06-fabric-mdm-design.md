# Fabric MDM — Design

Date: 2026-12-06 · Status: draft for approval (questions answered)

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
- **Approach A** (generic slot store).
- **Approvals:** each entity is set to *direct edit* or *approval required*. With approval required, edits wait in a change request and `Member` holds only approved values. Read-only users and downstream consumers never see pending edits. **No one approves their own request.**
- **B-31:** one-way promotion of configuration (and optionally reference data) dev → test → prod.
- **B-32:** outside systems write back through the API, using the normal validation and approval path.
- **Row scope:** up to 3 dimensions per entity, each tied to a reference attribute.
- **Volumes:** the slot caps (≈60 text, 30 decimal, 20 int/date/bool, 30 ref per entity; text ≤ 4000 chars) are accepted as sufficient. No hard numbers given, so spike S2 still tests 100k members.

## 3. Constraints (verified against docs, 2026-12-06)

| Constraint | Source | Consequence |
|---|---|---|
| Rayfin builds the DB schema from TypeScript `@entity` classes at deploy time | Learn: *Define data models* | Runtime entities need a generic storage design (→ Approach A) |
| `@role` policies support only `claims.X.eq(item.Y)` with `and`/`or`; claims are `sub`, `email`, `role` and optional custom claims | Learn: *Define data permissions* | Policies can't look up role-assignment tables. Fine-grained security must run in Functions |
| Custom claims via `udf.authClaims` / dynamic claims are **not supported on rayfin-local** | rayfin-local `differences.md` | Can't rely on claim-based roles locally |
| `ctx.getDataClient()` in Functions uses the **caller's** identity and permissions | Learn: *Functions — application authentication* | Unresolved: how a Function does a write the caller can't do directly (see §7, spike S1) |
| `ctx.sql` (SDK 2.0) is not supported on rayfin-local | rayfin-local | Don't use `ctx.sql` |
| Text without `max` → `NVARCHAR(MAX)` → breaks GraphQL metadata | Learn: *Troubleshooting* | All text slots bounded (≤ 4000) |
| No standalone `count()`. `totalCount` is not populated | Learn: *Read/write data* | Paging shows "next/prev", or counts come from an aggregate |
| Many-to-many not supported. PK is always UUID `id` | Learn | Join entities. Business keys are separate unique columns |
| Functions: 240 s timeout, ~4 MB payload, 30-day invocation logs | Learn: *Functions limits* | Import and publish run in chunks. Observability is limited |
| SQL/Warehouse/Lakehouse connectors on rayfin-local hit **real** Fabric items | rayfin-local | Publication (B-26) can't be tested purely locally |
| rayfin-local: SQLite, decimals stored as doubles (lose cents above ~10^13), SQLite collation | rayfin-local | Local tests are not byte-exact with Fabric (MSSQL). A Fabric dev-workspace test phase is required before go-live |
| rayfin-local on Windows: Defender ASR may block it from PowerShell 5.1 → use PowerShell 7 | rayfin-local | Dev setup note |

## 4. Approaches considered

| | A. Generic slot store in the app DB **(chosen)** | B. Real tables in a separate Fabric SQL DB | C. Codegen + redeploy per client |
|---|---|---|---|
| Runtime entities | Yes (metadata maps attribute → typed slot column) | Yes (DDL from Functions) | No (needs a developer deploy) |
| Uses Rayfin as designed | Yes: generated GraphQL, paging, filters | Mostly bypassed. All data goes through custom Functions | Yes |
| Testable on rayfin-local | Fully, except publication | Needs our own SQL Server in Docker next to it | Yes |
| Publication (B-26) | Needs a de-slot / pivot step | Nearly free via OneLake mirroring | Easy |
| Limits | Fixed slot count per type per entity, text ≤ 4000 | Function timeouts and payload limits on every read | — |

**Picked: A** (user decision, 2026-12-06). It uses the platform the way it was built, stays testable locally, and needs the least custom code. Its weak spot (publication) is one isolated component. B was dropped because it replaces most of Rayfin with our own code. C was dropped because it contradicts runtime self-service.

## 5. Design

### 5.1 Stack
- Rayfin **Universal App** template (`npm create @microsoft/rayfin@latest`). Frontend in `packages/frontend` (React + Vite from the template), entities in `packages/data`, contracts in `packages/shared`, Functions under `rayfin/functions`.
- Local backend: `rayfin-local serve` (SQLite in `.rayfin-local/`). Sign in as local users (`--sign-in-as user:<name>`) to simulate roles.
- Deployment later: `npx rayfin up --workspace <dev>` and then `<prod>` (B-30).

### 5.2 Data model (system entities, fixed in code)

Metadata:
- `Model` (code, name, description, owners: business owner / steward / technical owner → B-15)
- `Entity` (model_id, code, name, isReference flag → B-05, owner fields → B-15, `editMode` ∈ direct|approval, `scopeAttr1..3` → up to 3 row-scope dimensions, each pointing to a reference attribute such as Country or Business unit)
- `Attribute` (entity_id, code, name, dataType ∈ text|int|decimal|date|bool|reference, length, precision, scale, mandatory, defaultValue, displayOrder, displayWidth, isSensitive, referenceEntity_id, **slot** e.g. `txt07`)

Data:
- `Member`: one row per record of any entity. `entity_id`, `code` (business key, unique per entity), `name`, `status` ∈ draft|active|inactive|blocked|retired (B-06), `scope1..scope3` (copied from the entity's scope attributes on every save, so row filters are simple equality checks, B-23), `version` (int, optimistic concurrency), plus typed slots `txt01..txtNN` (`@text({max})`), `num01..numNN` (`@decimal`), `int01..`, `dt01..`, `bool01..`, `ref01..` (UUID of another Member).
- `MemberHistory`: a full row snapshot per change (memberId, version, changedBy, changedAt, channel ∈ ui|grid|import|api|rollback, changeRequest_id). This one table serves B-13 (history), B-14 (rollback = re-apply a snapshot as a new change) and B-16 (audit: diff consecutive snapshots for old/new values).

Workflow:
- `ChangeRequest` (entity_id, requestedBy, status ∈ draft|submitted|approved|rejected|applied, comment) + `ChangeRequestItem` (member_id or new, proposed slot values) + `Comment` + evidence files in Rayfin storage (B-17).
- `Release` (model_id, label, createdAt, createdBy, state ∈ open|published). "Published version" (B-12) = a named point in time: publishing records the release, and the publish job exports members as of that time from `MemberHistory`. No per-version copy of all members.

Security:
- `RoleAssignment` (user email/sub, role ∈ administrator|steward|requestor|approver|readonly, model_id/entity_id scope or null = all, scope1..scope3 values or null = all. A user is limited by all of the scopes set on one assignment, and several assignments add up)
- `AttributePermission` (attribute_id, role, access ∈ none|read|write) (B-22)

Ops:
- `ImportJob`, `PublishJob`, `RetentionPolicy` (B-18), `SyncPackage` (B-31).

### 5.3 Security enforcement
- Rayfin `@role` on every system entity: direct client access **denied** except harmless reads (for example metadata for UI rendering). All member reads and writes go through **Functions** (`getMembers`, `saveMembers`, `submitChangeRequest`, `approve`, `rollback`, ...). These Functions load the caller's `RoleAssignment`s, filter entities and rows, strip or deny attributes, validate against `Attribute` metadata, write `Member` + `MemberHistory` in one step, and return results.
- Reads behind a Function still use Rayfin's generated query engine. The Function takes the grid's filter/sort/page request, adds the caller's entity and row-scope predicates, runs it through `ctx.getDataClient()`, and strips attributes the caller may not see. We pass filters through. We don't build our own query engine. *(builder call)*
- **Open:** how a Function writes rows the caller can't write directly → spike S1 (§7). This decides whether the design holds as written.
- **Cross-environment identity** *(builder call)*: the stable key of a member is `entity.code + member.code`, never the UUID. Attribute slots are assigned deterministically, and metadata is always synced before data, so the same attribute lands in the same slot in every environment.

### 5.4 Grid and UI
- Excel-like grid (B-08): an open-source-friendly grid, the builder picks the library (candidate: AG Grid Community, MIT). Keyboard support and accessible errors (B-29).
- Screens: Model/Entity/Attribute designer (admin), Member grid + detail with history tab, Change request inbox (approver), Import wizard (map → preview → validate → commit), Admin: roles and scopes, retention, sync.

### 5.5 Integration
- Read/write APIs (B-24/25): the Functions' REST endpoints (Entra-secured) plus the app's GraphQL for metadata. No separate API service.
- Publication (B-26): a Function or Fabric pipeline turns slots back into named columns per entity and writes to a Lakehouse/Warehouse via a connector. **Only testable against a real Fabric dev workspace.** Locally we test the pivot logic only.
- Write-back / feedback loop (B-32): inbound changes from downstream go through the same `saveMembers` / `ChangeRequest` path (channel = api), never straight into tables.

## 6. Requirement feasibility

🟢 straightforward on Rayfin · 🟡 feasible with caveats · 🔴 not feasible as stated

| ID | Req | Rating | Notes |
|---|---|---|---|
| B-01..03 | Models, entities, attributes | 🟢 | Metadata tables. Attribute count capped by slots per type |
| B-04 | Mandatory/default/nullable | 🟢 | Validated in Functions from metadata |
| B-05 | Reference data | 🟢 | Entities flagged `isReference`, `ref` slots |
| B-06 | Lifecycle | 🟢 | `status` field, no deletes |
| B-07 | Search/filter/sort/page | 🟡 | Native GraphQL on slots. No total count. Filtering behind a Function needs a filter-passing design |
| B-08 | Bulk grid edit | 🟢 | Grid lib + batched `saveMembers` |
| B-09 | Excel/CSV import | 🟡 | Client-side parse, chunked commits (4 MB / 240 s limits) |
| B-10 | Export | 🟢 | Client-side generation from paged reads |
| B-11 | Duplicate detection | 🟡 | Configurable exact/normalized/fuzzy rules in a Function. Fuzzy over large entities is slow |
| B-12 | Draft & published versions | 🟡 | Change requests = drafts. Releases = published points in time. Not MDS-style full version copies |
| B-13 | Historical versions | 🟢 | `MemberHistory` |
| B-14 | Rollback | 🟢 | Per member or per release, applied as a new change |
| B-15 | Ownership metadata | 🟢 | |
| B-16 | Audit trail | 🟢 | Snapshot diffs. Channel recorded |
| B-17 | Comments & evidence | 🟢 | Rayfin storage (25 MiB/file locally) |
| B-18 | Retention | 🟡 | Needs a scheduled trigger. Rayfin has no scheduler → Fabric pipeline/notebook calling a Function on deploy. Manual locally |
| B-19 | Entra ID SSO | 🟢 | Fabric SSO when deployed. Locally simulated users |
| B-20..23 | RBAC, entity, attribute, row security | 🟡 | Function-enforced. Row scope: up to 3 dimensions per entity. **Depends on spike S1** |
| B-24/25 | Read/write APIs | 🟡 | Function REST endpoints. External callers need Entra tokens and Fabric item permission |
| B-26 | Publish to Lakehouse/Warehouse | 🟡 | Real Fabric only |
| B-27 | Availability & recovery | 🟡 | Mostly Fabric platform. We deliver a documented RPO/RTO + export-based backup |
| B-28 | Observability | 🟡 | Function logs (30 days), our own audit/job tables. No Application Insights hookup documented |
| B-29 | Accessibility | 🟢 | Design discipline, axe checks in tests |
| B-30 | Environment separation | 🟢 | `rayfin up --workspace dev/prod` |
| B-31 | Data sync between environments | 🟢 | Confirmed: one-way promotion dev → test → prod of configuration (models, entities, attributes, roles) and optionally reference data, as an export/import package keyed by codes |
| B-32 | Feedback loop / write-back | 🟢 | Confirmed: outside systems send changes in through the write API. Same validation and approval path as UI edits (channel = api) |

No requirement is 🔴 today. S1 failing would turn B-20..23 red as designed.

## 7. Spikes (phase 0, throwaway)

- **S1 — privileged writes from Functions.** Can a Function on rayfin-local (and, per docs, on Fabric) write `Member` rows that the caller can't write via GraphQL directly? Candidates: a policy that admits writes only when a server-set field matches (for example a per-call token stored by the Function), custom claims, or an app identity. **Gate** *(builder call)*: B-20..23 are Must Haves and UI-only security is an anti-goal, so downgrading to coarse policies is **not** acceptable. If none works, member data moves to Approach B (real tables in a Fabric SQL DB, written via Functions with the app identity), and metadata, workflow and UI stay as designed.
- **S2 — slot store performance.** 100k members, filter + sort + page via GraphQL on SQLite. Check that the cost is acceptable.
- **S3 — grid fit.** Chosen grid + 500-row batch save round trip.

## 8. Roadmap

| Phase | Scope | Exit criterion |
|---|---|---|
| 0. Foundations | rayfin-local install (PowerShell 7), scaffold Universal App, CI (lint, test), spikes S1–S3 | Spike results written down. Security approach confirmed |
| 1. Metadata & members | B-01..07, B-16 (audit via history), B-29 baseline | Admin builds a "Customer" entity in the UI. Steward creates, searches and retires members. All on rayfin-local |
| 2. Security | B-19..23, B-15 | Automated tests prove each role, entity, attribute and row-scope rule server-side |
| 3. Stewardship | B-08, B-12..14, B-17 | Grid bulk edit → change request → approve → history → rollback |
| 4. Data in/out | B-09..11, B-24/25, B-32 | Import wizard, export, duplicate rules, documented API |
| 5. Fabric dev workspace | First real deploy (`rayfin up --workspace dev`), B-26 publication, B-30 | Same test suite green on Fabric. Publication tables visible in the Lakehouse |
| 6. Operations & OSS readiness | B-18, B-27, B-28, B-31, docs, licence, sample config | A second "client" can be configured from docs alone |

## 8a. Calls made for later phases *(builder calls, revisit in phase 5)*
- Publication (B-26): Lakehouse Delta tables, one table per entity, named `<model>_<entity>`, columns from attribute codes. A full snapshot per published release, active members only, triggered by publishing a release. Releases are immutable once published.
- Hierarchies (B-10, B-24): parent-reference attributes only (recursive parent-child). Ordered, multi-level MDS-style explicit hierarchies stay out of scope until a client asks.

## 9. Left to the builder
- Exact slot counts per type (start: 60 text, 30 decimal, 20 int, 20 date, 20 bool, 30 ref), and text slot lengths.
- Grid, import (CSV/XLSX parser) and UI component libraries (must be permissive OSS licences).
- Function boundaries and naming, test framework, repo layout inside the template.

## 10. Repo hygiene
- `MDS_Requirements.xlsx` is client material. Keep it **out of git** (the repo goes open source). Store requirements in neutral form in `docs/requirements.md` instead.
