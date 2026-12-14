# Fabric MDM roadmap after 1.0 (design)

Date: 2026-12-14. Inputs: a Product Owner review, a Solution Architect review of the code, and online market research (sources at the end). Decisions marked **(PO)** were made by the human product owner; everything else is a proposal the next phase specs may refine.

## 1. Intent

1.0 replaces SQL Server Master Data Services (MDS) for Fabric teams. MDS is removed in SQL Server 2025 and Microsoft offers no successor; Talend MDM reached end of life in December 2024. The free, in-tenant MDS replacement space is open.

**Direction (PO):** first win the **MDS lift-and-shift**: an MDS team moves over without missing what they used. Once they run on Fabric MDM, it grows into their **golden-record MDM**: records from several source systems matched, merged and survived into one.

**Positioning:** the open-source, in-tenant MDS successor for Fabric. It competes on price (every commercial rival quotes per deal), data residency, the familiar MDS nouns, governed reads and writes, and auditable history. We do not claim enterprise golden-record MDM until 3.0 ships.

## 2. Goals, non-goals, anti-goals

**Goals (next 12 months)**
- 1.x: safe to run in production at 100k+ members per entity.
- 2.0: an MDS model with business rules and a hierarchy migrates and runs without workarounds.
- 3.0 (after): golden records from several sources.

**Non-goals (next 12 months)**
- Data enrichment (address or company registries), AI rule generation, profiling and DQ scorecards beyond duplicate flags.
- PIM features, multi-domain relationship graphs.
- An Excel add-in: import, export and grid paste are the answer.
- Own hosting or SaaS; two-way OneLake sync.
- A Fabric Workload Hub listing (see 4).

**Anti-goals** (unchanged from the master design): client-specific code, UI-only security, physical deletion, features that cannot be tested on rayfin-local without isolation.

## 3. Decisions (PO, 2026-12-14)

1. **Segment:** MDS lift-and-shift first, golden record after.
2. **Platform:** stay on Rayfin / Fabric Apps. No Extensibility Toolkit spike, no Workload Hub listing until a client asks.
3. **1.1 exit:** a production-like test environment, not a real production tenant.
4. **Release order:** approach A, foundations first (see 5).
5. **Alert check moves to 1.2.** The Rayfin sign-in has no access to the app's Application Insights, so alerting is built as a scheduled telemetry query plus a notification on the 1.2 job runner.

Calls I made, open to correction:
- **Source lineage from 2.0:** each member and each outbox event records `sourceSystem` and `sourceKey`, so 3.0 does not need a data migration.
- **Heavy matching in 3.0** runs as a Fabric notebook (Spark) writing back through the database, with the app in Rayfin around it; the 240 s Function limit does not fit it. Validate with a spike at the start of 3.0.
- **MCP:** read-only agent access, same security, over the existing API: stretch goal in 1.2.
- **i18n:** no translation yet. In 1.2 the server returns message codes alongside text, so a later German UI needs no server change.

## 4. Approaches considered for the release order

| | Order | Trade-off |
|---|---|---|
| **A (chosen)** | Production-ready, then jobs/notifications/service principal, then MDS parity, then golden record | Follows the code's dependencies; 1.1 stays small and testable. MDS teams wait longest for rules and hierarchies |
| B | Rules and hierarchies first | Faster MDS wins, but hierarchies built before the scale fixes likely get reworked, and SSIS jobs still cannot connect without a service principal |
| C | 1.1 = production-ready + rules engine | Rules ship earlier without breaking dependencies, but 1.1 grows and production readiness slips |

Why A: every later epic assumes scale, stable identity and an outbox. If a real MDS team appears and is blocked on rules, the rules engine (E9) can move into 1.2 without disturbing anything else; it has no dependency on the 1.x work.

## 5. Releases

### 1.1 "Production-ready"
- **E1 Hardening:** CI on GitHub Actions hosted runners for lint, unit and frontend tests on every PR; the integration suite (needs SQL Server and rayfin-local) stays a local pre-release check, with no self-hosted runner because the repo is public; pin Rayfin SDK versions; add indexes on entity `modifiedAt`, `scope1..3`, `name`, and on `mdm.MemberHistory (changeRequestId)` and `(model, entity, changedAt)`.
- **E2a Scale (cheap part):** grid shows a server-side total and stops accumulating rows; set-based duplicate blocking in SQL instead of loading 50,000 rows; the import preview reports when it stopped flagging instead of stopping silently.
- **E3 Identity:** role assignments and owners keyed on the Entra object id, email kept for display. First check that Rayfin exposes an object-id claim (`authz.ts` reads only `email` today); if it does not, E3 becomes platform-gated like E6. Existing installs are upgraded by filling the object id on each user's next sign-in, matched by email, so no Graph permission is needed; fix the bootstrap-admin re-grant (it should fire only on an empty database, not whenever no administrator exists).
- **E4 Ops:** a correlation id from UI to Function to history; a rehearsed restore; axe checks in CI. Alerts move to 1.2 (see 3).
- **Exit:** on a production-like test environment: load test at 100k members per entity passes the agreed latency (target and capacity size set in the 1.1 spec), restore rehearsed with RPO/RTO recorded, CI green.

### 1.2 "Never miss a change"
- **E5 Outbox and job runner:** an `mdm.Outbox` row written in the same transaction as history; a Fabric pipeline or notebook runs jobs (retention, publication pruning, outbox dispatch).
- **E7 Notifications:** email and Teams for new, decided and commented change requests.
- **E4b Alerts:** a scheduled telemetry query on the job runner notifies operators of Function errors and publication failures (B-28).
- **E8 Attachments** on change requests (B-17), with a retention category (B-18).
- **E2b Scale (rest):** indexed search replacing `LIKE '%x%'`, reference picker beyond 500, chunked publication, `setScopeAttrs` in batches.
- **E6 Service-principal API**, if Fabric Apps allows it; otherwise the blocker is documented.
- Message codes from the server (i18n groundwork). Stretch: **E16 read-only MCP**.
- **Exit:** approvers are notified within minutes; one alert fires end to end; retention and publication run on a schedule; an integration runs without a user account, or the platform blocker is documented.

### 2.0 "MDS parity"
- **E9 Business rules:** conditional validation, defaults and derived values, evaluated inside the existing check step.
- **E10 Hierarchies:** explicit and derived hierarchies and collections, with export (B-10), API (B-24) and publication.
- **E12 Versions:** lock and commit, period snapshots (B-12).
- **E13 MDS migration utility:** model, members and rules from an MDS database.
- **E11 Multi-step approval** with task queues.
- Source lineage (`sourceSystem`, `sourceKey`) on members and events.
- **Exit:** a reference MDS model with rules and a hierarchy migrates and runs end to end without workarounds.

### 3.0 "Golden record"
- **E18 Match, merge and survivorship:** set-based matching (notebook spike first), match-pair review for stewards, survivorship rules, merge as a versioned change that never deletes.
- Depends on E2, E5, E9 and source lineage.

### Unscheduled (pull in when someone takes them)
- E14 admin screens for retention and configuration promotion.
- E15 OneLake catalog endorsement ("master data") and semantic model generation. Purview Data Governance retires in November 2027, so target the OneLake catalog, not Purview.
- E17 German UI on top of the message codes.
- Reference data in the ops configuration export (B-31): confirm whether it is already covered.

## 6. Requirements still partly open

| ID | Gap | Closed in |
|---|---|---|
| B-10 | No hierarchy export | 2.0 (E10) |
| B-12 | No versions with lock and commit | 2.0 (E12) |
| B-17, B-18 | No attachments; retention runs by hand | 1.2 (E8, E5) |
| B-24, B-25, B-32 | No hierarchy read; delegated accounts only | 1.1 (E3), 1.2 (E6), 2.0 (E10) |
| B-27 | Restore not rehearsed | 1.1 (E4) |
| B-28 | No alerts or correlation | 1.1 (E4, correlation), 1.2 (E4b, alerts) |
| B-29 | Little automated accessibility testing | 1.1 (E4) |

## 7. Risks

- **Platform:** Rayfin and Fabric Apps are in preview; service-principal support and a scheduler are outside our control. 1.2 has a documented fallback for both.
- **Scale is unmeasured** on Fabric beyond the 100k spike locally; 1.1 measures it first.
- **OneLake mirror ignores MDM security**, and attributes made sensitive after publishing stay in earlier releases. Keep documenting; consider pruning old releases with the 1.2 job runner.

## 8. Left to each phase spec

The test environment (workspace, capacity size), latency targets, notification transport (Graph, Logic App or a Fabric activator), attachment storage (Rayfin storage or OneLake), rule syntax, hierarchy tables, the matching algorithm.

## Sources

- MDS removed in SQL Server 2025: https://learn.microsoft.com/sql/database-engine/discontinued-database-engine-functionality-in-sql-server
- Talend MDM end of life: https://help.qlik.com/talend/r/en-US/8.0/release-notes/mdm-end-of-life
- Profisee on Fabric: https://profisee.com/solutions/microsoft-enterprise/microsoft-fabric
- MDS to CluedIn architecture: https://learn.microsoft.com/en-us/azure/architecture/databases/architecture/migrate-master-data-services-with-cluedin
- Purview Data Governance to OneLake catalog: https://techcommunity.microsoft.com/blog/analyticsonazure/from-purview-data-governance-to-the-fabric-onelake-catalog/4573422
- Fabric data agent as MCP server: https://learn.microsoft.com/fabric/data-science/data-agent-mcp-server
