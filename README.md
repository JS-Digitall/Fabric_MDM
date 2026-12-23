<div align="center">

<img src="docs/images/banner.svg" alt="Fabric MDM: open-source master data management as a Microsoft Fabric App" width="100%">

<br>

![Licence](https://img.shields.io/badge/licence-MIT-11706a)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933)
![Runs on](https://img.shields.io/badge/runs%20on-Rayfin%20%2F%20Fabric%20Apps%20(preview)-5f6670)

**Open-source master data management as a Microsoft Fabric App.**
It replaces SQL Server Master Data Services (MDS) and keeps the same mental model: models, entities, attributes, members and history.

[What you get](#what-you-get) · [Requirements](#requirements) · [Get started](#get-started) · [Run it](#run-it) · [Security](#security) · [Known limits](#known-limits) · [Changelog](CHANGELOG.md) · [Whitepaper (PDF)](docs/whitepaper/fabric-mdm.pdf)

<img src="docs/images/member-grid.png" alt="The Customer member grid with three edited cells, a row count and the Save all and Discard buttons" width="900">

</div>

---

## Why Fabric MDM

For teams moving from SQL Server Master Data Services to Fabric, Fabric MDM takes its place. It runs inside your own Fabric tenant, keeps master data in a Fabric SQL database, and publishes it to your Lakehouse, next to the rest of your data.

Administrators design models, entities and attributes at runtime, in the app. Stewards keep the records clean in a fast grid and a detail form. Changes to sensitive entities go through an approval. Every change is kept in history and can be rolled back. Security is checked on the server for every call.

| You are… | What you get |
|---|---|
| **A data steward** | A dense, keyboard-friendly member grid: search, filter, sort, edit many cells and *Save all*. A detail form with lifecycle and full history. *Restore this version* when something went wrong. |
| **An administrator** | The designer for models, entities, attributes and scope dimensions, the *Changes need approval* switch, and the Security screen for roles, field access and owners. |
| **An approver** | An inbox of change requests in your scope, with the diff, comments, and approve or reject (one at a time or selected). |
| **A requestor** | Submit changes on approval entities, edit or withdraw your open request, and follow it under *My requests*. |
| **A reader** | Look up members. No changes, and no pending values. |

These match the five roles: `administrator`, `steward`, `requestor`, `approver` and `readonly`.

<details>
<summary><b>Words used in this README</b></summary>

| Word | Meaning |
|---|---|
| **Model** | A business area, such as *Customers* or *Products*. It holds entities |
| **Entity** | A list of records inside a model, like a table, such as *Customer* or *Supplier* |
| **Attribute** | A field of an entity: text, number, decimal, date, yes/no or a reference |
| **Member** | One record of an entity, with a code, a name, a status and its attribute values |
| **Reference entity** | A controlled lookup list, such as *Region* or *Country*, that other attributes point to |
| **Row scope** | Up to three attributes per entity (for example *Region*) that limit which members a role grant covers |
| **Steward** | The person who maintains members day to day |
| **Change request** | A proposed create, update or status change that waits for an approver |
| **Approval entity** | An entity with *Changes need approval* on. Members only hold approved values |
| **History** | Every version of a member: who, when, through which channel, and what changed |
| **Rollback** | Restoring an earlier version of a member as a new change. Nothing is deleted |
| **Release** | A numbered, read-only snapshot of an entity, published to the Lakehouse |
| **Business rule** | A check on an entity's members: conditions, then actions. An error refuses the save; a warning is kept on the member |
| **Hierarchy** | A tree built from reference attributes, such as Product → Subcategory → Category |
| **Model version** | All releases of a model's entities and hierarchies, published together when the model is committed |

</details>

## What you get

### Designer
Administrators build the data model in the app. No code and no redeploy.

- Models, entities and attributes, with type, length, precision, mandatory and default value.
- Reference entities for lookup lists, and reference attributes that point to them.
- Up to three scope dimensions per entity, used to limit role grants by row.
- A *Changes need approval* switch per entity.
- Change an attribute later: required, size (only grows) and default. An attribute is retired rather than deleted, and can be restored with its values.

<img src="docs/images/designer.png" alt="The designer showing the Customer entity: five attributes, the approval switch, Region as scope dimension 1 and the form for a new attribute" width="100%">

### Members
Stewards work in a split view: the member grid on the left, the selected member on the right.

- Search by code or name, filter by status, sort and page through large lists.
- Lifecycle: draft, active, inactive, blocked and retired. Nothing is physically deleted.
- A detail form with validation messages next to each field.
- If someone else saved the member first, the save is refused instead of overwriting their change.

### Grid bulk edit
Edit many cells, then press **Save all** to save them in one batch. Each failed cell shows its own error; the rest are saved.

- Paste a block from Excel. Numbers in the grid's locale are understood, including German formats such as `1.234,50`.
- The grid warns before you leave with unsaved edits.

### Change requests
On an approval entity, saves become change requests. Members keep only approved values.

- An inbox, *Waiting for me*, for approvers, and *My requests* for requestors.
- The diff of current and proposed values, and comments on each request.
- Approve or reject one request or a selection.
- No one approves their own request. Moving a member between regions needs an approver who covers both regions.

<img src="docs/images/change-requests.png" alt="The change request inbox with three pending Supplier requests: a status change, a create and an update" width="100%">

<img src="docs/images/change-request-detail.png" alt="A pending update request: payment terms change from Net 30 to Net 60, with a comment from the requestor and Approve and Reject buttons" width="100%">

### History and rollback
Every save writes a new version. The *Revisions* list shows who changed what, when and through which channel.

- **Restore this version** on an older entry shows what would change and asks for confirmation.
- A rollback is a new change: on a direct entity it is saved at once, on an approval entity it becomes a change request.
- It runs the same checks as a normal edit. If you cannot write one of the fields, the whole rollback is refused.
- The member's status is not restored; use the lifecycle actions for that.

<img src="docs/images/member-history.png" alt="Member C1001 in the detail pane: version 5 rolled back to version 3, and the preview for restoring version 4 listing name, segment and credit limit changes" width="100%">

### Import and export
**Import** on the entity toolbar loads members from Excel (`.xlsx`, first sheet) or CSV.

- Columns are mapped to attributes by code or name; you can change the mapping. A preview is checked by the server with the same rules as a normal save.
- Failed rows are skipped. Download them as a CSV with an *Error* column, fix them and import again. Blank cells never clear a value. The wizard does not import status; through the API, `importMembers` can create members as `draft` or `active` on entities without approval.
- On an approval entity every row becomes a change request, all in one inbox batch, at most 500 rows per file. Direct entities take up to 10,000 rows.
- **Export** writes the current filter and sort to CSV or Excel, with a *Version* column. On import, a row edited since the export fails with a conflict instead of overwriting.
- CSV must be UTF-8 (in Excel: *CSV UTF-8*) and use a dot for decimals. Imports show in history under the channel `import`.

### Duplicate rules
Administrators set up to 10 rules per entity in the catalog designer. A rule combines up to 5 fields (name or attributes), each compared *Exact*, *Ignore case and punctuation* or *Similar* (with a similarity threshold, 85% by default). A member matches when every field of any rule matches.

- While a member is entered or edited, the form lists *Possible duplicates* with links. The import preview flags matching rows; when every rule has an *Exact* field it reads only members that can match the file's rows.
- Duplicates are flagged, never blocked. Only members the user can read are compared, retired members are left out, and a rule on a field the user cannot read is skipped. At most 50,000 members are checked per entity. Import rows that were not checked (more members than that, or the preview ran out of time) say *Not checked for duplicates*.

### Business rules
Administrators define rules per entity under *Business rules* in the designer: conditions, then *then* and *else* actions, a severity and an optional message.

- Every create and change runs the enabled rules, on every path (form, grid, import, API). An error rule refuses the save; a warning rule saves and keeps the issue on the member.
- The grid has a *Rules* column with the issue count and a *Has warnings* filter; the member detail lists its issues; the import preview shows warnings per row.
- *Validate all* re-checks every member. The designer and grid say when rules changed since the last run.

### Derived hierarchies
Model administrators define hierarchies under *Hierarchies* in the designer: a leaf entity, then reference attributes bottom up. Levels may cross models, and the top level may point at itself, such as a category tree.

- Anyone who can read every level browses the hierarchy as a tree from the model's navigation. Children load on expand, a page at a time; members without a visible parent sit under *(none)*; a node opens its member.
- Export the tree to CSV or Excel, read it through the API (`getHierarchyChildren`, `readHierarchy`), and publish it to `pub.<model>_<hierarchy>`.

### Lock and commit
For period end, a model administrator locks a whole model, with an optional note that shows in a banner on every page of the model.

- While a model is locked, everyone else's member writes are refused (form, grid, import, rollback, submitting and approving change requests); rejecting stays allowed. Administrators fix the data.
- *Commit* checks that no member has warnings and that ruled entities are validated since their last rule change. Then it publishes every entity and hierarchy as one numbered model version and unlocks. A refused commit lists every reason and writes nothing.
- The model page lists its versions. Releases that belong to a version are never pruned. See the [period-end procedure](docs/operations.md#period-end-lock-and-commit-e12).

### Notifications and attachments
- Change requests notify approvers and requesters by email and post to a Teams channel per model, through Eventstream and Fabric Activator. Model administrators switch it on per model. Messages carry names and links, never values.
- Attach files to a change request (up to 2 MB, 5 per request). Whoever sees the request sees them; the uploader removes them while the request is open.
- Background jobs send the notifications and apply retention; global administrators see on the home page when each job last ran.

### Migration from MDS
`npm run ops -- mds migrate --pkg <file> [--apply]` moves an MDS model deployment package (model design, business rules, leaf members, derived hierarchies) into Fabric MDM through the normal Functions, and reports what it did not migrate. MDS checks arrive as warnings, so old data that breaks a rule is flagged instead of stopping the migration. See [mds-migration.md](docs/mds-migration.md).

### Publication to the Lakehouse
An administrator presses **Publish** on an entity to create a numbered, read-only release of its active members. Sensitive attributes are left out.

- Each release lands in the Lakehouse `mdm_publication` as `mdm_pub.<model>_<entity>`, usually within a minute.
- The entity's *Releases* list shows each release's number, time and row count. The `releaseNumber` column ties Lakehouse rows to it. The table keeps every release; [api.md](docs/api.md#publication) shows how to read the latest one.

### API
Other systems read and write master data through the same Functions the app uses, under the same roles, row scope, field access, approval and history. There is no separate API service.

- Sign in with a delegated Entra token of a dedicated integration account (`Item.Execute.All`). Service principals are not supported.
- Read with `queryMembers` (paged, with a `modifiedAt` watermark for changes since the last run). Write back with `updateMembers`, or `submitChangeRequests` on approval entities, up to 500 rows per call with per-row results.
- Writes show in history under the channel `api`.

See the [API guide](docs/api.md) for setup, the TypeScript client, every Function, limits and worked examples.

## Requirements

- **A Fabric capacity** larger than F2 ([why](docs/deploy.md#before-the-first-deploy)), with one workspace per environment (dev, test, prod).
- **An owner account per environment**, ideally a service account, with a Fabric licence and the Admin role on the workspace. It becomes the app's identity.
- **A first administrator:** a named person's Entra email.
- **A workstation** with Node.js 22.13 or newer, PowerShell 7, git and a clone of this repository.

## Get started

The [new-client guide](docs/new-client.md) takes you from an empty workspace to a working app in seven steps:

1. [Prerequisites](docs/new-client.md#1-prerequisites): the capacity, workspaces and accounts above, and the Rayfin CLI signed in as the owner.
2. [Deploy the app](docs/new-client.md#2-deploy-the-app): create the SQL database and Lakehouse, deploy with `npx rayfin up`, set three secrets. The first sign-in migrates the database and makes the first administrator; then add the Lakehouse shortcut.
3. [Rebrand](docs/new-client.md#3-rebrand-optional) (optional): app name, logo and accent colour in three files.
4. [Load the configuration](docs/new-client.md#4-load-the-configuration): start from the sample [Customers model](samples/customer-model.json), or promote one from another environment.
5. [Grant roles](docs/new-client.md#5-grant-roles) on the Security screen, and share the app item with your users.
6. [Set a retention policy](docs/new-client.md#6-set-a-retention-policy) for old versions, closed requests and the security log.
7. [Verify](docs/new-client.md#7-verify) on dev or test (never prod: it leaves a test model behind) with `npm run test:fabric` and a short checklist.

> [!IMPORTANT]
> Give end users **no role on the workspace**. Fabric mirrors every table to OneLake, ignoring MDM security. Share the app item instead. See [Data visibility in OneLake](docs/deploy.md#data-visibility-in-onelake).

## Run it

| Task | Where |
|---|---|
| Deploy another environment, check a deployment, read errors | [docs/deploy.md](docs/deploy.md) |
| Migrate a Microsoft MDS model | [docs/mds-migration.md](docs/mds-migration.md) |
| Close a period: lock, fix, commit a model version | [operations.md → Lock and commit](docs/operations.md#period-end-lock-and-commit-e12) |
| Run jobs (notifications, retention) and alerts on a schedule | [deploy.md](docs/deploy.md) step 8 |
| Backup and point-in-time restore | [operations.md → Backup and restore](docs/operations.md#backup-and-restore-b-27) |
| Monitoring with telemetry queries | [operations.md → Observability](docs/operations.md#observability-b-28) |
| Retention of old versions, requests and the security log | [operations.md → Retention](docs/operations.md#retention-b-18) |
| Promote configuration from dev to test to prod | [new-client.md → Load the configuration](docs/new-client.md#4-load-the-configuration) |
| Publish entities to the Lakehouse, and who can read them | [Publication](#publication-to-the-lakehouse), [operations.md → Data visibility](docs/operations.md#data-visibility) |
| Connect other systems | [docs/api.md](docs/api.md) |

The ops CLI (`npm run ops -- …`, from `app/`) covers configuration export and import, MDS migration, retention, jobs, the outbox and alerts.

## Security

Master data never goes straight from the browser to the database.

- **The Functions are the only path to the database.** They run with the app's own identity. Users get no database permission.
- **Every call is checked on the server:** role, entity, row scope and field rules. The UI only hides what the server would refuse anyway.
- **Five roles,** granted per model or entity and limited by row scope. Field access per role; sensitive fields stay hidden until access is granted.
- **Delegated administration:** a model administrator manages roles for their own model only. Owners per model and entity, and a log of every security change.
- **No existence oracle.** A member or request you may not see gives the same answer as one that does not exist.
- **Pending changes stay private.** Only the requester, approvers in scope and administrators see them. Readers never see pending values.
- **History is append-only.** Rollback adds a version; nothing is overwritten. Old versions are deleted only by a retention policy an administrator sets, and never a member's latest version.

The full design is in [the master design](docs/superpowers/specs/2026-12-06-fabric-mdm-design.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Known limits

- So far run on a Fabric dev workspace, not yet in production. Rayfin and Fabric Apps are in preview.
- The member grid loads at most 5,000 rows; it shows the total and asks you to refine the search beyond that.
- Published releases keep attributes that field rules hide from some roles; only sensitive attributes are left out. See [Data visibility](docs/operations.md#data-visibility).
- Jobs (outbox, retention) and alerts run from a scheduled task on a machine with a Rayfin CLI sign-in: Fabric's own schedules cannot call the app's Functions. See [deploy.md](docs/deploy.md) step 8.
- No admin screens for retention and configuration promotion; the ops CLI covers them.
- Attribute sizes only grow, and an attribute is retired rather than deleted: its column and values stay.
- The 100,000-member load test and the restore rehearsal have not been run yet; see [operations.md](docs/operations.md).
- API access needs a delegated integration account; Fabric Apps does not accept service principals yet ([api.md](docs/api.md#2-access)).
- Attachments are at most 2 MB each, 5 per request.
- Notifications go through Eventstream and Fabric Activator, which you set up once ([deploy.md](docs/deploy.md) step 9). Delivery through Activator has not yet been tested on a tenant with mail and Teams.
- One approval step per request.
- Rollback works per member only, not per release.

## Troubleshooting

| You see | What to do |
|---|---|
| The app shows nothing after sign-in | Your account has no role. An administrator grants one on the Security screen. The `MDM_BOOTSTRAP_ADMIN` secret only grants the first administrator on a fresh database, once; if that was already done, an existing administrator must grant you the role ([deploy.md](docs/deploy.md#deploy-an-environment)) |
| *This entity needs approval; submit a change request* | The entity has *Changes need approval* on. Submit the change for approval instead of saving |
| *Someone else changed this member* | Another user saved first. Reload the member, check their change and edit again |
| *A change is already pending for this member* | Only one open request per member. Edit or withdraw the open request, or wait for the decision |
| A deploy or Function call fails | See [Seeing errors](docs/deploy.md#seeing-errors) and [Observability](docs/operations.md#observability-b-28) |

Problems with local development are covered in [docs/dev-setup.md](docs/dev-setup.md).

## Contributing

Fabric MDM is a React frontend and TypeScript Functions on the Rayfin SDK, over a Fabric SQL database. Local development runs on **rayfin-local** and SQL Server: see [docs/dev-setup.md](docs/dev-setup.md), then [CONTRIBUTING.md](CONTRIBUTING.md) for the checks, rules and repository layout.

> [!WARNING]
> Do not run `npm run dev` or `npx rayfin dev` locally. They provision a backend **in Fabric**. Locally, always use `rayfin-local serve`.

Background reading: the [master design](docs/superpowers/specs/2026-12-06-fabric-mdm-design.md), the [requirements](docs/requirements.md), the design system in [DESIGN.md](DESIGN.md) and the product brief in [PRODUCT.md](PRODUCT.md).

## Licence

[MIT](LICENSE). Files that come from Microsoft's Rayfin app template keep Microsoft's MIT notice in [app/LICENSE](app/LICENSE).

<div align="center"><sub>Microsoft Fabric and SQL Server are trademarks of Microsoft. Screenshots show fictional sample data.</sub></div>
