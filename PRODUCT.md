# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Data stewards (primary).** They spend hours a day in member grids and detail forms: finding records, fixing values, moving members through their lifecycle, checking history. The design is optimised for them: dense, fast, keyboard-friendly daily work.
- **Administrators.** They design models, entities and attributes now and then, and grant access.
- **Readers.** They look up members; they cannot change data.

## Product Purpose

A reusable, open-source master data management app that runs inside Microsoft Fabric. It replaces SQL Server Master Data Services (MDS) for teams moving to Fabric. Success means stewards find it clearly more modern and faster to work in than MDS, while keeping the same mental model: models, entities, attributes, members, versions and history.

## Positioning

Native to Fabric: it is a Fabric App, stores master data in SQL Server in the customer's own workspace, and reaches the data only through governed functions. It keeps the MDS mental model, so MDS users don't have to relearn the domain.

## Operating Context

- Opened from inside the Microsoft Fabric portal, next to Fluent 2 based Microsoft tools.
- Used on desktop browsers during the working day, often for long sessions.
- Enterprise tenants, some of them locked down.

## Capabilities and Constraints

- Phase 1 (shipped): metadata designer (models, entities, attributes, reference entities, scope attributes) and member maintenance (grid with search, filter, sort and paging; detail form; lifecycle draft, active, inactive, blocked, retired; optimistic concurrency; full history).
- Phase 2 (shipped): security - field access with sensitive-by-default masking, delegated role administration by model/entity with a change log, owners, least-privilege app login.
- Phase 3a (shipped): grid bulk edit - edit cells in the member grid, paste a TSV block from Excel, Save all in one batch with per-cell errors.
- Phase 3b (shipped): change requests with approval - per-entity "Changes need approval" switch; form and grid submit for approval; an inbox to approve or reject (one at a time or selected), comments, and the requester editing or withdrawing their open request; scoped approvers, no self-approval.
- Phase 3c (shipped): rollback - "Restore this version" in member history, applied as a new change (a change request on approval entities). Phase 3 (stewardship) is complete.
- Phase 4a (shipped): import and export of members - export of the filtered grid to CSV or Excel; import wizard with column mapping, server-checked preview and failed-rows download; on approval entities every row becomes a change request in one inbox batch.
- Phase 4b (shipped): duplicate rules - administrators define up to 10 rules per entity (exact, ignore case and punctuation, or similar names); the member form and the import preview flag possible duplicates among the members the user can read. Nothing is blocked.
- Phase 4c (shipped): documented API - outside systems read and write through the same Functions as the app, signed in with a delegated Entra token of an integration account; batch writes from outside record channel api; a developer guide in docs/api.md. Phase 4 (data in and out) is complete.
- Phase 5a (shipped): first deploy to a Fabric dev workspace - the app migrates its Fabric SQL database itself and bootstraps the first administrator; a Fabric verification suite signs in through the Entra token exchange (B-24/25 verified); one workspace per environment with a repeatable procedure in docs/deploy.md (B-30).
- Phase 5b (shipped): publication (B-26) - an administrator publishes an entity as a numbered release (active members only, sensitive attributes left out) into the SQL table `pub.<model>_<entity>`; Fabric mirrors it to OneLake and a schema shortcut shows it in the Lakehouse `mdm_publication` as `mdm_pub.<model>_<entity>`. Releases are listed per entity in the UI. A release doesn't change, except that values of a newly sensitive attribute are removed.
- Phase 6 (shipped): operations and open-source readiness - refusals keep their message on Fabric; retention policies per category with a dry run (B-18); an ops CLI that exports and imports configuration between environments (B-31) and runs retention; a sample "Customers" model; docs for operations (backup and restore B-27, observability B-28) and for setting up a new client; MIT licence, CONTRIBUTING and SECURITY. All six phases are complete.
- Release 1.1 (shipped; load test and restore rehearsal not yet run): production readiness - CI on GitHub Actions and the Rayfin SDK pinned to 2.1.0; migration v9 indexes; role assignments bound to the Rayfin user id on first sign-in (roles follow a person across email changes) and change requests storing the requester's user id; the first administrator bootstrapped only once; the grid shows the member total and caps at 5,000 loaded rows; import preview prefilters duplicates and marks rows "Not checked for duplicates"; internal errors show a support reference; a 100k load test and a restore rehearsal runbook (not yet run).
- Release 1.2 (shipped; notification delivery and alerts not tested end to end): outbox and jobs, change-request notifications, operator alerts, attachments, indexed search and a searchable reference picker.
- Release 1.3 (shipped; verified on dev, load test and restore rehearsal skipped): retire, restore and change attributes; overdue-jobs warning for administrators; grid and member-detail usability fixes from a design review.
- Release 2.0 (shipped): MDS migration, business rules, derived hierarchies, lock and commit.
- Release 2.0.1 (shipped): small fixes from earlier reviews, a design review, README for 1.2 to 2.0.
- Release 2.1 (built; end-to-end run on dev open): the MDS migration converts business rules too.
- Release 2.2 (built; checks on dev open): "Safe at scale" - long statements finish, newly sensitive values leave the releases, a slow rule pattern cannot block the app, hierarchy releases hold active members only; integration tests in CI and a wider load test.
- Next: the go-live gate, then 3.0 "Golden record" (see [the roadmap](docs/superpowers/specs/2026-12-14-roadmap-design.md)). No production-ready workspace exists yet; the load test and restore rehearsal move to the go-live gate, which has no date and must pass before the first real go-live.
- Stack: React 19, Vite, Tailwind v4, AG Grid Community, lucide icons, Rayfin SDK.
- **Rebrandable per client:** the app is open source and reused by other organisations; no hard-coded brand beyond a replaceable accent and logo.
- **No external CDNs:** fonts and icons ship with the app or come from the system; locked-down tenants block Google Fonts and similar.
- UI language is English for now. German is not a confirmed requirement.

## Brand Commitments

Working name "Master Data". No logo, palette or voice is fixed yet.

## Evidence on Hand

- Requirements: `docs/requirements.md`; overall design: `docs/superpowers/specs/2026-12-06-fabric-mdm-design.md`.
- No customers, testimonials or benchmarks exist; do not invent any.

## Product Principles

1. The steward's working day comes first: fewer clicks, visible state and keyboard paths beat decoration.
2. Never lose or silently change data: conflicts, validation errors and lifecycle limits are always shown plainly.
3. Feel at home in Fabric, but be a tool of its own.
4. Familiar to MDS users: same nouns, same structure.
5. Reusable by others: everything brand-specific is a token.

## Accessibility & Inclusion

WCAG 2.2 AA (requirement B-29): contrast, full keyboard use, visible focus, and clear error messages.
