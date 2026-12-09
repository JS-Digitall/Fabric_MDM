<div align="center">

<img src="docs/images/banner.svg" alt="Fabric MDM: open-source master data management as a Microsoft Fabric App" width="100%">

<br>

![Status](https://img.shields.io/badge/status-phase%206%20of%206-11706a)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933)
![Runs on](https://img.shields.io/badge/runs%20on-Rayfin%20%2F%20Fabric%20Apps%20(preview)-5f6670)

**Open-source master data management as a Microsoft Fabric App.**
It replaces SQL Server Master Data Services (MDS) and keeps the same mental model: models, entities, attributes, members and history.

[Quick start](#quick-start) · [What's inside](#whats-inside) · [Security](#security) · [Troubleshooting](#troubleshooting) · [For developers](#for-developers) · [Design](docs/superpowers/specs/2026-12-06-fabric-mdm-design.md) · [Requirements](docs/requirements.md)

<img src="docs/images/member-grid.png" alt="The Customer member grid with three edited cells, a row count and the Save all and Discard buttons" width="900">

</div>

---

Administrators design models, entities and attributes at runtime, in the app. Stewards keep the records clean in a fast grid and a detail form. Changes to sensitive entities go through an approval. Every change is kept in history and can be rolled back. Security is checked on the server for every call.

## Status

All six phases are done, including import and export, duplicate rules, the [API](docs/api.md), publication to the Lakehouse, retention and configuration promotion. Development runs locally on **rayfin-local** and **SQL Server**. The app is deployed to a Fabric dev workspace ([deploy.md](docs/deploy.md)). To set it up for your organisation, follow [docs/new-client.md](docs/new-client.md); to run it, [docs/operations.md](docs/operations.md).

| Phase | Scope | Done |
|---|---|---|
| 0. Foundations | rayfin-local and local SQL Server, scaffold, test harness, feasibility spikes | ✅ |
| 1. Metadata and members | Designer for models, entities and attributes; members with lifecycle, search and history | ✅ |
| 2. Security | Roles, entity, attribute and row scope, sensitive fields, audit log | ✅ |
| 3. Stewardship | Grid bulk edit, change requests with approval, history and rollback | ✅ |
| 4. Data in and out | Import wizard, export (4a, done); duplicate rules (4b, done); documented API (4c, done) | ✅ |
| 5. Fabric dev workspace | First real deploy and separate environments (5a, done); publication to the Lakehouse (5b, done) | ✅ |
| 6. Operations and open-source readiness | Clear refusals on Fabric (6a); retention, backup and monitoring docs (6a); configuration promotion with the ops CLI and a sample model (6b); licence, contributing, security and new-client guide (6c) | ✅ |

The full roadmap with exit criteria is in the [design, section 8](docs/superpowers/specs/2026-12-06-fabric-mdm-design.md#8-roadmap).

## Who it is for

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

</details>

## Quick start

Everything runs locally. Nothing touches a Fabric workspace. The full guide is [docs/dev-setup.md](docs/dev-setup.md).

1. **Install the prerequisites:** Node.js 22.13 or newer, PowerShell 7 (`pwsh`), [rayfin-local](https://github.com/microsoft/rayfin-local) and SQL Server 2025 Developer. Check rayfin-local with `rayfin-local --version`.
2. **Create the local database:** a database `mdm_dev`, an app login `mdm_app` and an owner login `mdm_owner`. Put both connection strings in `app/packages/tests/.env.local` (git-ignored). The exact steps are in [Local MDM database](docs/dev-setup.md#local-mdm-database-sql-server).
3. **Install and check:**
   ```powershell
   cd app
   npm install
   rayfin-local doctor
   ```
4. **Create the schema and give yourself a role:**
   ```powershell
   npm run db:migrate -- --grant admin@example.com:administrator --grant steward@example.com:steward
   ```
5. **Start the app,** signed in as the administrator:
   ```powershell
   $env:MDM_SQL_CONNECTION = (Get-Content packages/tests/.env.local)[0].Substring(19)
   rayfin-local serve --reset --sign-in-as user:admin@example.com
   ```
   The app opens on <http://localhost:5173>. Restart `serve` with another `--sign-in-as user:<email>` to try another role.

> [!WARNING]
> Do not run `npm run dev` or `npx rayfin dev` locally. They provision a backend **in Fabric**. Locally, always use `rayfin-local serve`. To deploy to Fabric with `npx rayfin up`, follow [docs/deploy.md](docs/deploy.md).

## What's inside

### Designer
Administrators build the data model in the app. No code and no redeploy.

- Models, entities and attributes, with type, length, precision, mandatory and default value.
- Reference entities for lookup lists, and reference attributes that point to them.
- Up to three scope dimensions per entity, used to limit role grants by row.
- A *Changes need approval* switch per entity.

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
- Failed rows are skipped. Download them as a CSV with an *Error* column, fix them and import again. Blank cells never clear a value, and status is not imported.
- On an approval entity every row becomes a change request, all in one inbox batch, at most 500 rows per file. Direct entities take up to 10,000 rows.
- **Export** writes the current filter and sort to CSV or Excel, with a *Version* column. On import, a row edited since the export fails with a conflict instead of overwriting.
- CSV must be UTF-8 (in Excel: *CSV UTF-8*) and use a dot for decimals. Imports show in history under the channel `import`.

### Duplicate rules
Administrators set up to 10 rules per entity in the catalog designer. A rule combines up to 5 fields (name or attributes), each compared *Exact*, *Ignore case and punctuation* or *Similar* (with a similarity threshold, 85% by default). A member matches when every field of any rule matches.

- While a member is entered or edited, the form lists *Possible duplicates* with links. The import preview flags matching rows.
- Duplicates are flagged, never blocked. Only members the user can read are compared, retired members are left out, and a rule on a field the user cannot read is skipped. At most 50,000 members are checked per entity.

### API
Other systems read and write master data through the same Functions the app uses, under the same roles, row scope, field access, approval and history. There is no separate API service.

- Sign in with a delegated Entra token of a dedicated integration account (`Item.Execute.All`). Service principals are not supported.
- Read with `queryMembers` (paged, with a `modifiedAt` watermark for changes since the last run). Write back with `updateMembers`, or `submitChangeRequests` on approval entities, up to 500 rows per call with per-row results.
- Writes show in history under the channel `api`.

See the [API guide](docs/api.md) for setup, the TypeScript client, every Function, limits and worked examples.

### Security
- Five roles: administrator, steward, requestor, approver and reader (`readonly`).
- Grants per model or entity, limited by row scope.
- Field access per role. Sensitive fields are hidden by default until access is granted.
- Delegated administration: a model administrator manages roles for their own model only.
- Owners per model and entity, and a change log of every security change.

## Security

Master data never goes straight from the browser to the database.

- **The Functions are the only path to the database.** They run with the app's own identity. Users get no database permission.
- **Every call is checked on the server:** role, entity, row scope and field rules. The UI only hides what the server would refuse anyway.
- **No existence oracle.** A member or request you may not see gives the same answer as one that does not exist.
- **Pending changes stay private.** Only the requester, approvers in scope and administrators see them. Readers never see pending values.
- **History is append-only.** Rollback adds a version; nothing is overwritten. Old versions are deleted only by a retention policy an administrator sets, and never a member's latest version.
- **Least privilege locally, too.** The app login `mdm_app` has no `db_owner`; migrations run with a separate owner login.

The full design is in [docs/superpowers/specs/2026-12-06-fabric-mdm-design.md](docs/superpowers/specs/2026-12-06-fabric-mdm-design.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Troubleshooting

| You see | What to do |
|---|---|
| rayfin-local is blocked by Defender | Run it from PowerShell 7 (`pwsh`), not Windows PowerShell 5.1 |
| The app shows nothing after sign-in | Your email has no role. Run `npm run db:migrate -- --grant <email>:administrator` and sign in as that email |
| *--app-user needs MDM_SQL_ADMIN_CONNECTION (an owner login)* | Add the `MDM_SQL_ADMIN_CONNECTION` line to `app/packages/tests/.env.local`. See [Upgrading from phase 1](docs/dev-setup.md#upgrading-from-phase-1) |
| *This entity needs approval; submit a change request* | The entity has *Changes need approval* on. Submit the change for approval instead of saving |
| *Someone else changed this member* | Another user saved first. Reload the member, check their change and edit again |
| *A change is already pending for this member* | Only one open request per member. Edit or withdraw the open request, or wait for the decision |

<details>
<summary><b>Known limits</b></summary>

- Deployed to a Fabric dev workspace only; no production deployment yet. See [docs/deploy.md](docs/deploy.md).
- Published releases keep attributes that field rules hide from some roles; only sensitive attributes are left out. See [Data visibility](docs/operations.md#data-visibility).
- Retention runs when someone starts it (`npm run ops -- retention run --apply`); schedule it yourself.
- No admin screens for retention and configuration promotion; the ops CLI covers them.
- No attachments on change requests.
- No notifications. Approvers check their inbox.
- One approval step per request.
- Rollback works per member only, not per release.
- rayfin-local differs from Fabric in places, for example in decimals and text collation. See [Known differences from Fabric](docs/dev-setup.md#known-differences-from-fabric).

</details>

## For developers

From `app/`:

```powershell
npm run typecheck     # TypeScript, all packages
npm run lint          # frontend lint
npm test              # frontend component tests with axe accessibility checks
npm run build         # data package and frontend build
npm run test:int      # integration tests against rayfin-local serve and SQL Server
npm run db:migrate    # mdm schema migrations and least-privilege grants
npm run test:fabric   # verification suite against the active Fabric deployment
npm run ops -- …      # ops CLI: config export/import, retention (docs/operations.md)
```

> [!CAUTION]
> `npm run test:int` **wipes the local MDM database** (`mdm_dev`) and migrates it again. Re-run `npm run db:migrate -- --grant …` afterwards. Start `serve` without `--sign-in-as` for these tests.

`npm run dev` exists in `package.json` but runs `rayfin dev`, which provisions in Fabric. Do not use it locally.

**Repository layout**

| Path | What it holds |
|---|---|
| `app/packages/frontend` | React 19, Vite, Tailwind v4 and AG Grid: every screen |
| `app/packages/functions` | The Functions: the only code that reaches SQL Server, plus migrations |
| `app/packages/shared` | Types shared by frontend, Functions and tests |
| `app/packages/tests` | Unit, integration and Fabric verification tests |
| `app/packages/ops` | The ops CLI: configuration export and import, retention |
| `samples/` | A sample model in configuration package format |
| `docs/` | Requirements, dev setup, deploy, operations, new-client guide, API, design specs and implementation plans |

**Read next:** the [master design](docs/superpowers/specs/2026-12-06-fabric-mdm-design.md), the [phase specs](docs/superpowers/specs/) and [plans](docs/superpowers/plans/), the design system in [DESIGN.md](DESIGN.md), the product brief in [PRODUCT.md](PRODUCT.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE). Files that come from Microsoft's Rayfin app template keep Microsoft's MIT notice in [app/LICENSE](app/LICENSE).

<div align="center"><sub>Microsoft Fabric and SQL Server are trademarks of Microsoft. Screenshots show fictional sample data.</sub></div>
