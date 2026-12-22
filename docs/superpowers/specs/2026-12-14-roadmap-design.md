# Fabric MDM roadmap after 2.1 (design)

Date: 2026-12-14, revised 2026-12-22 on `release/2.1`. Inputs to this revision: Solution Architect, Product Owner, over-engineering ("ponytail") and security reviews of the code and documents (findings in section 6). Decisions marked **(PO)** were made by the human product owner; everything else is a proposal the next phase specs may refine.

## 1. Intent

1.0 replaces SQL Server Master Data Services (MDS) for Fabric teams. MDS is removed in SQL Server 2025 and Microsoft offers no successor; Talend MDM reached end of life in December 2024. The free, in-tenant MDS replacement space is open.

**Direction (PO):** first win the **MDS lift-and-shift**: an MDS team moves over without missing what they used. Once they run on Fabric MDM, it grows into their **golden-record MDM**: records from several source systems matched, merged and survived into one.

**Positioning:** the open-source, in-tenant MDS successor for Fabric. It competes on price (every commercial rival quotes per deal), data residency, the familiar MDS nouns, governed reads and writes, and auditable history. We do not claim enterprise golden-record MDM until 3.0 ships.

## 2. Goals, non-goals, anti-goals

**Goals (next 12 months)**
- Done in 1.3 to 2.1: an MDS model moves over with its members, derived hierarchies and most business rules; rules, lock and commit work in the app.
- 2.2: what the app promises about security, history and scale is true at 100k+ members per entity, and automated tests guard it.
- Go-live (whenever a production-like workspace exists): safe to run in production at that size.
- 3.0 (after): golden records from several sources.

**How we know it works** (proposed; the PO sets the targets)
- One real MDS model migrated by a team other than ours, with the time it took and what they had to re-create by hand.
- That team runs one full period end (lock, validate, commit) and reads the result from the Lakehouse.
- No finding rated "must" in section 6 is open at go-live.

**Non-goals (next 12 months)**
- Data enrichment (address or company registries), AI rule generation, profiling and DQ scorecards beyond duplicate flags.
- PIM features, multi-domain relationship graphs.
- An Excel add-in: import, export and grid paste are the answer.
- Own hosting or SaaS; two-way OneLake sync.
- A Fabric Workload Hub listing (see 3).
- Explicit (hand-ordered) hierarchies, collections and multi-step approval, until a client asks.

**Anti-goals** (unchanged from the master design): client-specific code, UI-only security, physical deletion, features that cannot be tested on rayfin-local without isolation.

## 3. Decisions

**(PO), 2026-12-14**

1. **Segment:** MDS lift-and-shift first, golden record after.
2. **Platform:** stay on Rayfin / Fabric Apps. No Extensibility Toolkit spike, no Workload Hub listing until a client asks.
3. **Order:** 1.3 "Prove it" before new MDS features, then a slimmer 2.0.
4. **No production-ready workspace exists yet.** Nothing that needs one may block a release.

**(PO), 2026-12-16**

5. **E13b** (migration of MDS business rules) moved from 2.0 to 2.1.

**(PO), 2026-12-22**

6. **2.2 "Safe at scale" comes before 3.0** (sections 4 and 5).
7. **Newly sensitive values are blanked in existing releases,** committed versions included, with a security-log entry. A committed version stays fixed except for values that must not be visible.
8. **A hierarchy release holds active members only,** like an entity release.

**Calls I made, open to correction**

- Numbers measured on the dev workspace are indicative, not the production proof.
- Production proof is a **go-live gate** (section 5) with no date and no version. Until it passes, the app is not declared production-ready.
- Attributes are **retired** (hidden), never deleted: the column and history stay.
- An attribute's type cannot be changed. Add a new attribute and import the values.
- **Source lineage** (`sourceSystem`, `sourceKey`) moves to 3.0: no second source exists yet, and adding nullable columns later is cheap. Cost: members changed before 3.0 carry no source key.
- **Heavy matching in 3.0** runs as a Fabric notebook (Spark) writing back through the database; the 240 s Function limit does not fit it. Spike first.
- **Message codes** shipped in 1.2; a German UI needs no server change.

## 4. Approaches considered for this revision

| | Order | Trade-off |
|---|---|---|
| **A (PO, 2026-12-22)** | 2.1, then a small 2.2 "Safe at scale", then 3.0 | Golden record waits one short release |
| B | 2.1, then 3.0; fix the findings along the way | Merging builds on publication, rules and long SQL statements, which is where the findings are |
| C | Wait for the go-live gate before any new work | Safest, but the gate has no date, and decision 4 rules it out |

The previous revision chose 1.3 "Prove it" before a slimmer 2.0 **(PO)**; both have shipped.

## 5. Releases

### Shipped

| Release | Content | Exit criteria still open |
|---|---|---|
| 1.0 | MDS core: models, members, security, stewardship, import/export, API, publication | none |
| 1.1 | CI, pinned SDK, indexes, stable identity, grid cap, restore runbook, load test written | load test not run, restore not rehearsed (go-live gate) |
| 1.2 | Outbox and jobs, notifications, alerts, attachments, indexed search, reference picker, message codes | notification delivery and alert not tested end to end (go-live gate) |
| 1.3 "Prove it" | Attribute changes (retire, widen, mandatory, default), overdue jobs visible | the load test and restore on dev were skipped (go-live gate) |
| 2.0 "MDS parity" | E13a MDS migration of model and members, E9 business rules, E10 derived hierarchies, E12 lock and commit | end-to-end migration on dev, carried into 2.1 |
| 2.0.1 | Small fixes from earlier reviews, design review, README for 1.2 to 2.0 | none new |

Two 1.2 items are closed without building them:
- **Service-principal API:** the platform does not allow it yet ([api.md](../../api.md#2-access)). Watch Fabric Apps.
- **Publication on a schedule:** the job runner handles the outbox and retention only. Publishing stays a deliberate administrator action.

### 2.1 "MDS rules" (built, not released)

1. **E13b MDS migration, rules:** the migration CLI converts MDS business rules into E9 rules and reports the ones it cannot express.

- **Exit:** a reference MDS model with rules and a derived hierarchy migrates and runs end to end on dev without workarounds. **Still open.**
- **Tag it** (F14): from 2.1 on, every release gets a git tag, so an environment can be rebuilt at the version it runs.

### 2.2 "Safe at scale" (next)

Fixes what the 2026-12-22 reviews found. No new user features. Design: [release 2.2](2026-12-22-release-2.2-design.md). Numbers refer to section 6. In this order:

1. **Long SQL statements finish (F1):** set the SQL request timeout just under the Function limit on both connection pools. One line each, and it comes first because publishing, commits, migrations and the load test all depend on it.
2. **Security promises hold (F2 to F5):** blank newly sensitive values in existing releases; log approval mode and row-scope changes; put a time limit on rule patterns; publish only active members in hierarchies.
3. **The safety net runs by itself (F7 to F9):** the integration suite in CI, starting with the security, privilege and lock tests; the intended 30-second test limit applied; vulnerable packages updated and `npm audit` in CI. Spike first: does rayfin-local run on a CI machine next to SQL Server? If not, run the suite before each release and record the result in the changelog.
4. **The load test measures the risky paths (F6):** add publish, commit, validate all, a hierarchy expand and a full hierarchy export. Without them the go-live gate can pass while these fail.
5. **Less to maintain (F10, F15 to F17):** one transaction helper instead of three; template tests, the starter `Item` entity and the unused animation package removed.
6. **Readers and documents (F12, F14):** a documented query for "the latest release" and "model version n" in the Lakehouse; README, PRODUCT and changelog match what shipped.

- **Exit:** a test proves a statement longer than 15 seconds succeeds; each of F2 to F5 has a test that fails without its fix; the integration suite is green in CI or recorded for the release; the extended load test runs at a small size on rayfin-local.
- **Not in 2.2:** faster hierarchy reads (the numbers from item 4 decide), new screens, new rule types.

### Go-live gate (not a release)

Runs when a production-like workspace and a tenant with mail and Teams exist, at the latest before the first real go-live. It has been open since 1.1, so **name an owner and a target client**; without them the risk only grows with each release.

- 2.2 is deployed there.
- Load test at 100k members per entity passes the agreed latency, on the capacity the client will use, including publish, commit, validate all and hierarchies.
- Restore rehearsed there, with RPO and RTO recorded.
- A change request reaches the approver by email and Teams within minutes; one alert fires end to end.
- Deployed with a service account; jobs run unattended for a week on an always-on host.
- The account that runs the jobs is accepted by the client's security team, or can do no more than run jobs (F11).
- A reference reader outside the project finds the latest release in the Lakehouse from the documentation alone.

### 3.0 "Golden record"

- **E18 Match, merge and survivorship:** set-based matching (notebook spike first), match-pair review for stewards, survivorship rules, merge as a versioned change that never deletes. Includes source lineage.
- Depends on 2.0 rules and on 2.2 (long statements, CI).
- Start only when a client with a second source system is named; until then the notebook spike is enough.

### Unscheduled (pull in when someone takes them or a client asks)

- E13c "must be unique" for an attribute (F13): an MDS check that has no equivalent here. First candidate to pull in if a pilot model uses it.
- E10b explicit hierarchies and collections.
- E11 multi-step approval with task queues. To my knowledge MDS has no built-in equivalent; verify before treating it as parity.
- E14 admin screens for retention and configuration promotion.
- E15 OneLake catalog endorsement ("master data") and semantic model generation. Purview Data Governance retires in November 2027, so target the OneLake catalog, not Purview.
- E16 read-only MCP for agents over the existing API.
- E17 German UI on top of the message codes.

Dropped: chunked publication and batched scope updates. Each is already one set-based statement; revisit only if the load test says so, after F1.

## 6. What is still open

### Requirements

| ID | Gap | Closed in |
|---|---|---|
| B-16 | Approval mode and row-scope changes are not recorded | 2.2 (F3) |
| B-22 | Values published before an attribute was marked sensitive stay in the Lakehouse | 2.2 (F2) |
| B-26 | Hierarchy releases contain draft, inactive and blocked members | 2.2 (F5) |
| B-24, B-25, B-32 | Delegated accounts only, no service principal | platform |
| B-27 | Restore not rehearsed | go-live gate |
| B-28 | Alerts not tested end to end | go-live gate |

B-10, B-12 and the hierarchy part of B-24 closed in 2.0.

### Review findings, 2026-12-22

Lens: A architect, P product owner, L lean, S security. Paths are under `app/packages` unless they start at the repository root.

| # | Lens | Rating | Finding | Where | Planned |
|---|---|---|---|---|---|
| F1 | A | must | No SQL request timeout is set, so the driver stops every statement after 15 s. The Function limit is 240 s, and start-up asks SQL Server to wait up to 120 s for its lock | `functions/src/db.ts`, `functions/src/bootstrap.ts` | 2.2 |
| F2 | S | must | Marking an attribute sensitive leaves its values in existing releases. Retention never prunes a committed version, so there they stay for good | `functions/src/mdm/catalog-functions.ts`, `retention.ts` | 2.2 |
| F3 | S | must | Turning approval off and on, and changing row-scope attributes, writes no security-log entry | `catalog-functions.ts` (`setEditMode`, `setScopeAttrs`) | 2.2 |
| F4 | S | must | A slow pattern in a business rule blocks the whole Function process: `^(a+)+$` took 1.9 s on 28 characters and grows exponentially. Delegated entity administrators can write rules, and 2.1 imports patterns | `rules.ts` | 2.2 |
| F5 | S, A | must | Hierarchy releases take every member that is not retired; entity releases take active ones only | `hierarchy-functions.ts` (`loadTree`), `publication-functions.ts` | 2.2 |
| F6 | A | should | The load test measures queries and import preview only. Hierarchy reads rebuild the whole tree for every page and wait for a load-test result that is never taken | `tests/src/fabric/load.fabric.test.ts`, `hierarchy-functions.ts` | 2.2, go-live gate |
| F7 | A, S | should | CI never runs the integration tests, which hold the role, privilege and lock checks | `.github/workflows/ci.yml` | 2.2 |
| F8 | A | should | The 30 s limit does not reach the unit tests, which use 5 s; two failed on a busy machine and passed alone | `tests/vitest.config.ts` | 2.2 |
| F9 | S | should | `npm audit` reports 1 high (`tedious`) and 5 moderate in shipped packages; CI does not check | `app/package-lock.json` | 2.2 |
| F10 | L, A | should | Three copies of the transaction helper; the catalog copy turns a deadlock into a server error instead of "try again" | `catalog-functions.ts`, `security-functions.ts`, `member-core.ts` | 2.2 |
| F11 | S | should | The scheduled jobs need a global administrator's sign-in on a host, which can also read and change all master data | `jobs-functions.ts`, `alerts-functions.ts` | go-live gate |
| F12 | P | should | Release tables keep every release; nothing tells a reader how to pick the current one, which MDS subscription views did | `docs/api.md` | 2.2 |
| F13 | P | should | MDS "must be unique" rules do not migrate and cannot be re-created | `docs/mds-migration.md` | E13c, unscheduled |
| F14 | P | should | No git tag for any release; README and changelog lag behind (import status, ops CLI scope, 1.1.0 "unreleased") | repository, `README.md`, `CHANGELOG.md` | 2.1 tag, 2.2 |
| F15 | L | nice | About 11,000 lines test the Microsoft starter template, not this app | `app/scripts` | 2.2 |
| F16 | L, S | nice | The template's `Item` entity is still deployed: any signed-in user can store rows in it | `data/src/Item.ts` | 2.2 |
| F17 | L | nice | `framer-motion` is installed and never imported | `frontend/package.json` | 2.2 |

Reviewed and left as they are, because the documents already decide them: administrators' row scopes do not limit their administration; a lock does not stop design changes; adding a mandatory attribute fills existing members without a history version.

## 7. Risks

- **No production workspace:** problems that only show on real capacity, tenant policies or mail will surface late. Six releases have been built without this proof. The go-live gate keeps it visible; an owner and a pilot client would close it.
- **Platform:** Rayfin and Fabric Apps are in preview; service principals and a native scheduler are outside our control.
- **Jobs depend on a CLI sign-in** on one machine; an interactive-login prompt stops notifications, alerts and retention. The home page shows it since 1.3; it does not remove it. That sign-in is also a powerful one (F11).
- **Notifications are unverified** past the Eventstream; Teams channel posts may not work ([e7 design](2026-12-14-e7-notifications-design.md)).
- **OneLake mirror ignores MDM security**, and published releases keep attributes that field rules hide from some roles. Keep documenting. Data already copied out of the Lakehouse cannot be called back.
- **Fixes without a safety net:** until F7 is done, the tests that protect roles and locks run only when a developer remembers to.

## 8. Left to each phase spec

How the CI database is set up, the exact time limit for rule patterns, the test workspace for the go-live gate, latency targets, the matching algorithm.

## Sources

- MDS removed in SQL Server 2025: https://learn.microsoft.com/sql/database-engine/discontinued-database-engine-functionality-in-sql-server
- Talend MDM end of life: https://help.qlik.com/talend/r/en-US/8.0/release-notes/mdm-end-of-life
- Profisee on Fabric: https://profisee.com/solutions/microsoft-enterprise/microsoft-fabric
- MDS to CluedIn architecture: https://learn.microsoft.com/en-us/azure/architecture/databases/architecture/migrate-master-data-services-with-cluedin
- Purview Data Governance to OneLake catalog: https://techcommunity.microsoft.com/blog/analyticsonazure/from-purview-data-governance-to-the-fabric-onelake-catalog/4573422
- Fabric data agent as MCP server: https://learn.microsoft.com/fabric/data-science/data-agent-mcp-server
