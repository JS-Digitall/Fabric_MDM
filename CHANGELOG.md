# Changelog

## 2.2.0 (unreleased)

"Safe at scale": large models can be published and migrated, a slow rule cannot block the app, sensitive values leave the releases, and tests guard it. See the [design](docs/superpowers/specs/2026-12-22-release-2.2-design.md).

**Read before you upgrade**
- **Migration v19 deletes data for good.** It removes the values of every attribute that is marked sensitive now from all published releases, committed model versions included. If you still need such values, copy them out first.
- **Hierarchies whose definition now uses a sensitive attribute** lose the parents of that step's entity in all their releases, for good, also in releases built with an earlier definition. If you still need them, copy them out first.
- **Large hierarchy releases take time:** about 30 seconds per million rows on a local SQL Server. If the upgrade needs more than 230 seconds, the app does not start. Pruning may not help; [deploy.md](docs/deploy.md) says how to clear the parents before the upgrade. It also says what not to do during the upgrade.
- **Hierarchy releases hold fewer members from now on:** active ones only, as entity releases already did. Browsing and `readHierarchy` still show every member that is not retired. Earlier releases stay as they are.

**Security**
- **Marking an attribute sensitive** clears its values from every release at once, and the parents in hierarchy releases that use it. The app asks before it does this; the dry run of `ops config import` says it too. A publish running at the same time cannot bring the values back. Copies already taken out, old OneLake files and some older hierarchy releases are not reached ([operations.md](docs/operations.md)).
- **The security log** now records changes of the approval mode and the row scope (action `entity`).

**Server**
- **Long statements** may run 230 seconds instead of the driver's 15, for the app and the migration command.
- **Rule patterns** get one second per value and about three seconds per call. A pattern that runs out of time is an error of its rule, never "no match", so the save is refused; *Validate all* stores it as an issue.
- **Marking an attribute sensitive or changing a length or precision** waits for running publishes and holds back new ones until it is done.
- **Saves waiting for a lock** hold up everyone else much later: the app opens up to 50 database connections instead of 10.
- ***Validate all*** answers *Could not be saved, try again* when a batch loses a deadlock. Before, its members counted as checked, so a commit could rely on old results.
- **Designer actions** that lose a deadlock answer *Could not be saved, try again* instead of an internal error.
- **Starter table:** the template's unused `Item` table is closed for writing; until now any signed-in user could store rows in it. Rows already there stay. It is not removed, because a deployment of an app without data entities would leave the old permissions in place.
- **Database driver:** updated to a version without the known endless loop (`tedious` 20.6).

**Tests and maintenance**
- **CI** runs the integration tests against SQL Server and rayfin-local, and checks the shipped packages for known vulnerabilities.
- **Load test:** covers publish, commit, *Validate all*, expanding a hierarchy and a full hierarchy export. A small version runs with the integration tests. The full size is still to be run ([operations.md](docs/operations.md#load-test)).
- **Removed:** the template's own tests, `npm run test:template` and the unused `framer-motion` package.

**Docs:** how to read the latest release or one model version in the Lakehouse ([api.md](docs/api.md#publication)).

**Not checked yet:** on a Fabric dev workspace, how long mirroring takes to empty a cleared column in the Lakehouse, and whether older table versions can still be read there; that the starter table refuses writes after a deployment; the updated database driver, which is made for Node 22 while the Node version on Fabric is not documented (a fallback for Node 20 is built in).

## 2.1.0 (unreleased)

"MDS rules": `mds migrate` now converts MDS business rules too. No database migration and no change to the API or the app; only the ops CLI changes. See [mds-migration.md](docs/mds-migration.md#business-rules) and the [design](docs/superpowers/specs/2026-12-22-e13b-mds-rules-design.md).

- **Rules migrate:** conditions with And, Or and Not, Else, defaults, set and joined values, required, not valid, comparisons, ranges, lengths, patterns and lists of allowed values. They arrive before the members, so every member is validated as it loads.
- **Checks arrive as warnings:** a member that breaks one is saved and flagged, and the flag blocks a commit, as in MDS.
- **Nothing is dropped silently:** a rule that cannot be expressed is skipped whole and reported with its MDS text and the reason; split and disabled rules are reported too.
- **Re-running** a migration on a model migrated with 2.0 adds its rules; run *Validate all* on each entity afterwards. **Rules you re-created by hand under the same name are replaced**, so read the dry run first ([details](docs/mds-migration.md#business-rules)).
- **Config import** matches business rules by name ignoring case, as the database does, instead of stopping on a duplicate.

**Not in this release:** *must be unique*, generated values, *has changed*, workflows, scripts, rules on consolidated members, and conditions on another entity's attributes other than the code.

## 2.0.1 (2026-12-21)

"Clean slate": the small findings collected since 1.0, a design review, and a README that covers 1.2 to 2.0. No migration and no change a client must react to. See the [design](docs/superpowers/specs/2026-12-21-release-2.0.1-design.md) and the [design review](docs/superpowers/specs/2026-12-21-design-review-2.0.1.md).

**Server**
- **Saves under load:** a save that loses a deadlock now answers *Could not be saved, try again* (the retry message [api.md](docs/api.md) already names) instead of an internal error. A failed rollback no longer hides the error that caused it.
- **Attribute changes** re-read the attribute under a lock and refuse with a conflict if someone changed it meanwhile.
- **Owners:** more than 1000 characters in all has its own message (was "At most 20 owners"); `setOwners` without `entityCode` is a validation error (pass `null` for the model).
- **Security log:** adding a sensitive attribute is logged as a field-access change; moving a grant to another model is logged under both models.
- **Grants:** a global grant with a scope is refused (model-wide grants keep theirs). Updating or revoking a grant outside your reach now answers like an unknown id, with no existence oracle (was a `Forbidden` error).
- **Filters:** two roles on the same rows no longer hide an attribute's filter.
- **Least privilege:** the app login gets schema control only on model schemas and `pub`, not on every other schema in the database.
- **Catalog:** field-access rules load with one query per model instead of one per entity.

**UI**
- **Security, field access:** a changed cell keeps its new value while it saves; errors name the field and role, and one cell's save no longer clears another's error.
- **Security:** the grant dialog says that scopes on a model-wide grant apply per entity, and, on an older global grant that still holds scopes, warns that saving removes them so the grant covers all rows. A failed *Load more* in the change log keeps the loaded entries. Owners show the saved, normalized list.
- **Member detail:** fields hidden from you are listed once above the revisions instead of on every version; the create form leaves out fields you cannot read.
- **Designer:** a default you may not read shows the hidden marker instead of "—"; the disabled *Sensitive* box on a scope attribute says why.

**Docs:** README sections for business rules, derived hierarchies, lock and commit, notifications and attachments, attribute changes and MDS migration; whitepaper 2.0.1.

**Not in this release:** the create form's "Only someone with access to … can create this member" wording (an accepted shortcut); `Assignment.id` stays optional (authz builds assignments without ids); caching the rule lookups per call (after the load test); deleting models, so Fabric test runs still leave `F…` models; popovers following scroll; the outbox `invocationId` (the SDK has none); the member-grid toolbar wrapping below about 900 px. Two frontend component tests (ImportWizard, ModelLock) still time out now and then when the whole suite runs under load; they pass alone.

## 2.0.0 (2026-12-16)

MDS parity: migration, business rules, derived hierarchies, lock and commit. The migration of MDS business rules (E13b) moved to 2.1; until then, re-create rules in the Designer. The [whitepaper](docs/whitepaper/fabric-mdm.pdf) is refreshed for 2.0.

- **MDS migration (E13a):** `npm run ops -- mds migrate --pkg <file> [--apply]` moves an MDS model deployment package (model design and leaf members) into Fabric MDM through the normal Functions and reports what it did not migrate. See [mds-migration.md](docs/mds-migration.md).
- **Member codes:** any printable characters, 1 to 100, without leading or trailing whitespace (was letter or digit first, then `_ . -`). `-1` and `N/A` are now valid codes.
- **Import rows take an optional `status`** (`draft` or `active`), applied only when the row creates a member; an error on approval entities.
- **Business rules (E9):** administrators define rules per entity in the Designer ("Business rules": conditions, then and else actions, severity, optional message). Every create and change of name or values runs the enabled rules on every path; an error rule refuses the save, a warning rule saves and keeps the issue on the member (`validationStatus`, `validationIssues`). "Validate all" re-checks every member, and the Designer and grid say when rules changed since the last run. The grid has a Rules column with the issue count and a "Has warnings" filter; the member detail lists its issues; the import preview shows warnings per row. Releases carry `validationStatus`; configuration packages carry the rules. See [api.md](docs/api.md).
- **Derived hierarchies (E10):** model administrators define hierarchies in the Designer ("Hierarchies": a leaf entity, then reference attributes bottom up, levels may cross models, an optional recursive top level such as a category tree). Everyone who can read every level browses the hierarchy as a tree from the model's navigation (children load on expand, a page at a time with "Show more"; members without a visible parent sit under "(none)"; a node opens its member) and exports it to CSV or Excel; `getHierarchyChildren` and `readHierarchy` read it through the API. Administrators publish hierarchy releases to `pub.<model>_<hierarchy>`; configuration packages and the MDS migration carry hierarchies. The member export now writes values the caller may not read as `(hidden)` instead of empty. See [api.md](docs/api.md).
- **Lock and commit (E12):** model administrators lock a whole model for period end (an optional note shows in a banner on every page of the model), so everyone else is held off member writes (form, grid, import, rollback, change-request submit and approve; rejecting stays allowed) and refused with `locked`, while administrators fix the data. "Commit" checks that no member has warnings and that ruled entities are fully validated since their last rule change, then publishes every entity and hierarchy as one numbered model version (with an optional label) and unlocks; a refused commit lists every reason and writes nothing. The model page lists versions; `pub.ModelVersion` joins a version to its releases; releases of a version are never pruned. New Functions `lockModel`, `unlockModel`, `commitModel`, `listModelVersions`; see [api.md](docs/api.md) and the period-end procedure in [operations.md](docs/operations.md#period-end-lock-and-commit-e12).

## 1.3.0 (2026-12-15)

"Prove it": attribute changes and job visibility. Deployed to the dev workspace and verified there (18 of 18). The 100,000-member load test and the restore rehearsal are still not run, so production readiness stays with the go-live gate of [the roadmap](docs/superpowers/specs/2026-12-14-roadmap-design.md).

- **Retire and restore attributes:** an administrator hides an attribute; its column, values and history are kept and every path (validation, import, export, publication, rollback) ignores it. Restore brings it back. Migration v15 adds `mdm.Attribute.retiredAt`.
- **Change attributes:** `updateAttribute` changes required, size and default. Sizes only grow; a published release table widens with them. Making an attribute required is refused while live members have no value.
- **Configuration promotion:** an attribute retired in the target, and every step that needs it (field access, duplicate rules, scope dimensions, reference rows), is reported as a conflict, so `--allow-conflicts` applies the rest cleanly.
- **Designer:** a "Change attribute" section edits, retires and restores attributes.
- **Jobs:** the home page shows global administrators when each job last started and warns when one is overdue. [deploy.md](docs/deploy.md) step 8 asks for an always-on host and a service account.
- **Grid and member detail:** the side detail closes with a Close button or Escape and takes focus when opened; dates show the full year; the duplicate notice no longer pushes Save; plainer search, retire and count wording; grid rows no longer animate.

## 1.2.0 (2026-12-14)

- **Outbox:** every member change, change request event (submitted, updated, withdrawn, decided, commented) and publish writes an outbox event in the same transaction. Keys only, no attribute values.
- **Jobs:** `runJobs` dispatches outbox events and runs retention once a day, within the Function time limit; `listJobs`, `setJobEnabled` and `retryOutbox` manage them. The ops CLI has `jobs` and `outbox` commands.
- **Retention:** new categories `releases` (keeps each entity's latest release) and `outbox` (30 days by default).
- **Notifications:** change requests notify approvers and requesters by email and post to a Teams channel per model, through an Eventstream and Fabric Activator. Model administrators switch it on per model; bulk actions send one summary. Messages carry names and links, never values.
- **Alerts:** `npm run ops -- alerts check`, run by the jobs' scheduled task, emails global administrators about calls that failed with an internal error, publication included. Each failure is reported once.
- **Attachments:** files on change requests (up to 2 MB, 5 per request), visible to whoever sees the request; the uploader removes them while the request is open. New retention category `attachments`.
- **Scale:** search matches the start of code or name, using the indexes; a leading `*` still matches anywhere. A reference with more than 500 choices becomes a text box that searches as you type.
- **Service principals (E6):** not possible yet. Fabric Apps does not issue a session for an app-only token; [docs/api.md](docs/api.md#2-access) documents the blocker and how to run an integration as a dedicated user account meanwhile.
- **Message codes:** every field error carries its English `template` with `{placeholders}` and their `params` next to `message`, so a translated UI needs no server change.
- **Whitepaper:** [docs/whitepaper/fabric-mdm.pdf](docs/whitepaper/fabric-mdm.pdf), built from Typst with `typst compile --root . docs/whitepaper/fabric-mdm.typ docs/whitepaper/fabric-mdm.pdf`.

## 1.1.0 (2026-12-14)

Production readiness. The 100,000-member load test and the restore rehearsal are written up in [docs/operations.md](docs/operations.md) but not yet run on a production-like environment, so the app is still not declared production-ready.

- **CI and SDK:** GitHub Actions workflow for the checks that need no database; the Rayfin SDK is pinned to 2.1.0.
- **Indexes:** migration v9 indexes entity tables (modified time, name, scope 1 to 3) and history.
- **Stable identity:** role assignments are bound to the person's Rayfin user id on first sign-in, so roles follow them across email changes. Change requests store the requester's user id, so the four-eyes check survives an email change. Requests still pending from before 1.1 get the id when the requester first signs in with an email grant; older decided requests keep none.
- **Bootstrap:** the first administrator is granted only once, on a fresh database.
- **Grid:** shows the member total and loads at most 5,000 rows.
- **Import:** the preview prefilters duplicates for rules with an exact field and marks rows that were not compared as "Not checked for duplicates".
- **Errors:** internal errors show a support reference.
- **Load test and restore rehearsal:** a Fabric load test at 100,000 members and a restore runbook with a results table.

## 1.0.0 (2026-12-09)

First complete release. Built in seven phases, each with a design spec in [docs/superpowers/specs](docs/superpowers/specs/) and a plan in [docs/superpowers/plans](docs/superpowers/plans/).

- **Foundations:** rayfin-local and local SQL Server, scaffold, test harness, feasibility spikes.
- **Metadata and members:** designer for models, entities and attributes; members with lifecycle, search and history ([#2](https://github.com/JS-Digitall/Fabric_MDM/pull/2)).
- **Design framework:** Title Block design system, own UI kit and split-view workspace ([#3](https://github.com/JS-Digitall/Fabric_MDM/pull/3)).
- **Security:** roles, entity, attribute and row scope, sensitive fields, delegated roles, audit log, least privilege ([#4](https://github.com/JS-Digitall/Fabric_MDM/pull/4)).
- **Stewardship:** grid bulk edit with Save all and Excel paste ([#5](https://github.com/JS-Digitall/Fabric_MDM/pull/5)); change requests with approval and comments ([#6](https://github.com/JS-Digitall/Fabric_MDM/pull/6)); member rollback ([#7](https://github.com/JS-Digitall/Fabric_MDM/pull/7)).
- **Data in and out:** import and export of members in CSV and Excel ([#8](https://github.com/JS-Digitall/Fabric_MDM/pull/8)); duplicate rules and the documented API ([#9](https://github.com/JS-Digitall/Fabric_MDM/pull/9)).
- **Fabric:** deploy, separate environments and publication to the Lakehouse ([#10](https://github.com/JS-Digitall/Fabric_MDM/pull/10)).
- **Operations and open-source readiness:** clear refusals on Fabric; retention, backup and monitoring docs; configuration promotion with the ops CLI and a sample model; licence, contributing, security policy and new-client guide ([#11](https://github.com/JS-Digitall/Fabric_MDM/pull/11)).
