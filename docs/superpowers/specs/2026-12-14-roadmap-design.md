# Fabric MDM roadmap after 1.2 (design)

Date: 2026-12-14, revised the same day after 1.2 was merged. Inputs: Product Owner, Solution Architect and over-engineering ("ponytail") reviews of the roadmap and the code, and the market research behind the first version (sources at the end). Decisions marked **(PO)** were made by the human product owner; everything else is a proposal the next phase specs may refine.

## 1. Intent

1.0 replaces SQL Server Master Data Services (MDS) for Fabric teams. MDS is removed in SQL Server 2025 and Microsoft offers no successor; Talend MDM reached end of life in December 2024. The free, in-tenant MDS replacement space is open.

**Direction (PO):** first win the **MDS lift-and-shift**: an MDS team moves over without missing what they used. Once they run on Fabric MDM, it grows into their **golden-record MDM**: records from several source systems matched, merged and survived into one.

**Positioning:** the open-source, in-tenant MDS successor for Fabric. It competes on price (every commercial rival quotes per deal), data residency, the familiar MDS nouns, governed reads and writes, and auditable history. We do not claim enterprise golden-record MDM until 3.0 ships.

## 2. Goals, non-goals, anti-goals

**Goals (next 12 months)**
- 1.3: everything that can be proven without a production workspace is proven, and the gaps that would block daily use are closed.
- 2.0: an MDS model with a derived hierarchy migrates and runs without workarounds; business rules, lock and commit work in the app.
- 2.1: MDS business rules migrate too.
- Go-live (whenever a production-like workspace exists): safe to run in production at 100k+ members per entity.
- 3.0 (after): golden records from several sources.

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

**Calls I made, open to correction**

- 1.3 measures on the dev workspace. Those numbers are indicative, not the production proof.
- Production proof is a **go-live gate** (section 5) with no date and no version. Until it passes, the app is not declared production-ready.
- Attributes are **retired** (hidden), never deleted: the column and history stay.
- An attribute's type cannot be changed. Add a new attribute and import the values.
- **Source lineage** (`sourceSystem`, `sourceKey`) moves to 3.0: no second source exists yet, and adding nullable columns later is cheap. Cost: members changed before 3.0 carry no source key.
- **Heavy matching in 3.0** runs as a Fabric notebook (Spark) writing back through the database; the 240 s Function limit does not fit it. Spike first.
- **Message codes** shipped in 1.2; a German UI needs no server change.

## 4. Approaches considered for this revision

| | Order | Trade-off |
|---|---|---|
| **A (chosen, PO)** | 1.3 "Prove it", then a slimmer 2.0 | New MDS features wait one release |
| B | Keep the releases, only correct status and cut scope | Smallest edit, but production proof keeps no owner or gate |
| C | Straight to the slimmer 2.0, prove production with the first client | Fastest to MDS features, but the first client finds the problems |

## 5. Releases

### Shipped

| Release | Content | Exit criteria still open (moved to 1.3 or the go-live gate) |
|---|---|---|
| 1.0 | MDS core: models, members, security, stewardship, import/export, API, publication | none |
| 1.1 | CI, pinned SDK, indexes, stable identity, grid cap, restore runbook, load test written | load test not run, restore not rehearsed |
| 1.2 | Outbox and jobs, notifications, alerts, attachments, indexed search, reference picker, message codes | notification delivery and alert not tested end to end |
| 2.0.1 | Small fixes from earlier reviews, design review, README for 1.2 to 2.0 | none new |

Two 1.2 items are closed without building them:
- **Service-principal API:** the platform does not allow it yet ([api.md](../../api.md#2-access)). Watch Fabric Apps.
- **Publication on a schedule:** the job runner handles the outbox and retention only. Publishing stays a deliberate administrator action.

### 1.3 "Prove it"

- **Load and restore on dev:** run the 100k load test and the restore rehearsal on the dev workspace and record them with the capacity size in [operations.md](../../operations.md). Fix only what the numbers show.
- **Jobs that can't stop unnoticed:** administrators see when jobs last ran, with a warning when they are overdue. Document running the task on an always-on host.
- **Attribute changes:** retire an attribute; make it mandatory or optional (refused while existing members would break it); widen length or precision; change the default. This is the one new feature, because today one modelling mistake is permanent.
- **Exit:** load and restore results recorded from dev; an overdue job is visible in the app; a wrong attribute can be corrected without the database; CI and the local integration suite green.

### 2.0 "MDS parity"

In this order:

1. **E13a MDS migration, model and members:** a CLI that reads an MDS database and produces the configuration package and member imports the app already accepts.
2. **E9 Business rules:** conditional validation, defaults and derived values in the existing check step, plus a **validate all** report over existing members.
3. **E10 Derived hierarchies:** a tree view over the existing reference attributes, with export (B-10), API (B-24) and publication.
4. **E12 Lock and commit** (B-12). No version copies: published releases are already the fixed snapshots.
E13b (MDS migration of rules) moved to 2.1 (PO decision, 2026-12-16).

- **Exit:** a reference MDS model with a derived hierarchy migrates and runs end to end on dev without workarounds; its rules are re-created in the Designer.

### 2.1 "MDS rules"

1. **E13b MDS migration, rules:** the migration CLI converts MDS business rules into E9 rules and reports the ones it cannot express.

- **Exit:** a reference MDS model with rules and a derived hierarchy migrates and runs end to end on dev without workarounds.

### Go-live gate (not a release)

Runs when a production-like workspace and a tenant with mail and Teams exist, at the latest before the first real go-live:

- Load test at 100k members per entity passes the agreed latency, on the capacity the client will use.
- Restore rehearsed there, with RPO and RTO recorded.
- A change request reaches the approver by email and Teams within minutes; one alert fires end to end.
- Deployed with a service account; jobs run unattended for a week on an always-on host.

### 3.0 "Golden record"

- **E18 Match, merge and survivorship:** set-based matching (notebook spike first), match-pair review for stewards, survivorship rules, merge as a versioned change that never deletes. Includes source lineage.
- Depends on 2.0 rules.

### Unscheduled (pull in when someone takes them or a client asks)

- E10b explicit hierarchies and collections.
- E11 multi-step approval with task queues. To my knowledge MDS has no built-in equivalent; verify before treating it as parity.
- E14 admin screens for retention and configuration promotion.
- E15 OneLake catalog endorsement ("master data") and semantic model generation. Purview Data Governance retires in November 2027, so target the OneLake catalog, not Purview.
- E16 read-only MCP for agents over the existing API.
- E17 German UI on top of the message codes.

Dropped: chunked publication and batched scope updates. Each is already one set-based statement; revisit only if the load test says so.

## 6. Requirements still partly open

| ID | Gap | Closed in |
|---|---|---|
| B-10 | No hierarchy export | 2.0 (E10) |
| B-12 | No versions with lock and commit | 2.0 (E12) |
| B-24 | No hierarchy read | 2.0 (E10) |
| B-24, B-25, B-32 | Delegated accounts only, no service principal | platform |
| B-27 | Restore not rehearsed | 1.3 on dev, go-live gate for real |
| B-28 | Alerts not tested end to end | go-live gate |

## 7. Risks

- **No production workspace:** problems that only show on real capacity, tenant policies or mail will surface late. The go-live gate keeps them visible.
- **Platform:** Rayfin and Fabric Apps are in preview; service principals and a native scheduler are outside our control.
- **Jobs depend on a CLI sign-in** on one machine; an interactive-login prompt stops notifications, alerts and retention. 1.3 makes that visible, it does not remove it.
- **Notifications are unverified** past the Eventstream; Teams channel posts may not work ([e7 design](2026-12-14-e7-notifications-design.md)).
- **OneLake mirror ignores MDM security**, and published releases keep attributes that field rules hide from some roles. Keep documenting.

## 8. Left to each phase spec

The MDS objects the migration reads, rule syntax, how "validate all" stays within the Function time limit, the tree view, what lock and commit blocks, the test workspace for the go-live gate, latency targets, the matching algorithm.

## Sources

- MDS removed in SQL Server 2025: https://learn.microsoft.com/sql/database-engine/discontinued-database-engine-functionality-in-sql-server
- Talend MDM end of life: https://help.qlik.com/talend/r/en-US/8.0/release-notes/mdm-end-of-life
- Profisee on Fabric: https://profisee.com/solutions/microsoft-enterprise/microsoft-fabric
- MDS to CluedIn architecture: https://learn.microsoft.com/en-us/azure/architecture/databases/architecture/migrate-master-data-services-with-cluedin
- Purview Data Governance to OneLake catalog: https://techcommunity.microsoft.com/blog/analyticsonazure/from-purview-data-governance-to-the-fabric-onelake-catalog/4573422
- Fabric data agent as MCP server: https://learn.microsoft.com/fabric/data-science/data-agent-mcp-server
