// Fabric MDM whitepaper. Build from the repository root: typst compile --root . docs/whitepaper/fabric-mdm.typ docs/whitepaper/fabric-mdm.pdf
// Layout follows the Fabric Powertools whitepaper; colours and type follow DESIGN.md (Title Block): accent #11706a, Segoe UI.
// --root . lets the paper use the screenshots in docs/images.

#let dark = rgb("#11706a")
#let light = rgb("#7cc3bb")
#let ink = rgb("#1f2328")
#let muted = rgb("#5f6670")
#let box-bg = rgb("#f4f4f3")
#let line-c = rgb("#e3e3e0")
#let tint = rgb("#e6f2f0")
#let danger = rgb("#b42318")
#let display = ("Segoe UI", "Calibri", "Arial")
#let body-font = ("Segoe UI", "Calibri", "Arial")

#set document(title: "Fabric MDM: Whitepaper", author: "Fabric MDM contributors")
#set text(font: body-font, size: 10pt, fill: ink, lang: "en")
#set par(justify: false, leading: 0.78em, spacing: 1.15em)
#set list(indent: 0.4em, body-indent: 0.6em, marker: text(fill: dark, weight: "bold")[–])
#set enum(indent: 0.4em, body-indent: 0.6em)
#show link: it => text(fill: dark, underline(offset: 2pt, stroke: 0.5pt + light, it))
#show raw: set text(font: ("Consolas", "Courier New"), size: 8.8pt)
#show raw.where(block: false): it => box(fill: box-bg, inset: (x: 3pt), outset: (y: 2.5pt), radius: 3pt, it)
#show raw.where(block: true): it => block(fill: box-bg, inset: 12pt, radius: 6pt, width: 100%, it)

#show heading: set text(font: display, fill: ink)
#show heading.where(level: 1): it => {
  v(30pt, weak: true)
  block(below: 10pt, sticky: true, text(size: 21pt, weight: "bold", tracking: 0.01em, { if it.numbering != none { text(fill: light, counter(heading).display("1")); h(12pt) }; upper(it.body) }))
  block(below: 22pt, sticky: true, rect(width: 34pt, height: 4pt, fill: dark))
}
#show heading.where(level: 2): it => block(above: 22pt, below: 9pt, sticky: true, text(size: 11.5pt, weight: "bold", tracking: 0.03em, upper(it.body)))
#show heading.where(level: 3): it => block(above: 14pt, below: 6pt, sticky: true, text(size: 10pt, weight: "bold", fill: dark, it.body))
#set heading(numbering: "1.1")

#let textbox(body, title: none, accent: dark) = block(fill: box-bg, radius: 8pt, inset: (x: 16pt, y: 14pt), width: 100%, breakable: false, {
  if title != none { block(below: 7pt, text(weight: "bold", fill: accent, upper(text(size: 8.5pt, tracking: 0.1em, title)))) }
  body
})
#let fact(n, label) = block(width: 100%, {
  text(font: display, size: 22pt, weight: "bold", fill: dark, n)
  linebreak()
  text(size: 9pt, fill: muted, label)
})
#let chip(t, fill: white, stroke: line-c, color: ink) = box(fill: fill, stroke: 0.8pt + stroke, radius: 4pt, inset: (x: 6pt, y: 6pt), text(size: 7.8pt, weight: "bold", fill: color, t))
#let flow(..steps) = {
  let s = steps.pos()
  block(width: 100%, breakable: false, {
    for (i, st) in s.enumerate() {
      // the arrow travels with the step after it, so a wrapped line never ends on an arrow
      box(if i > 0 { box(baseline: -3.5pt, line(length: 7pt, stroke: 1.2pt + light)); box(baseline: -1pt, polygon(fill: light, (0pt, 0pt), (5pt, 2.5pt), (0pt, 5pt))); h(2pt) } + st)
      h(0pt, weak: true)
    }
  })
}
#let last(t) = chip(fill: dark, stroke: dark, color: white, t)
#let tbl(..args) = {
  set text(size: 9pt)
  // short tables never split: a header or one row stranded on a page reads as a layout error
  block(breakable: false, width: 100%, table(stroke: (x, y) => (bottom: if y == 0 { 1pt + dark } else { 0.5pt + line-c }), inset: (x: 6pt, y: 7pt), align: left + top,
    ..args.named(), ..args.pos()))
}
#let th(t) = text(weight: "bold", fill: dark, size: 8.2pt, tracking: 0.06em, upper(t))
#let shot(path, caption) = figure(box(stroke: 0.6pt + line-c, radius: 4pt, clip: true, image(path, width: 100%)), caption: text(size: 8.5pt, fill: muted, caption), supplement: none, numbering: none)

// ---------- cover ----------
#page(margin: 0pt, fill: dark, header: none, footer: none)[
  // a ruled member grid, the app's working surface, as on the README banner
  #place(top + right, dx: -56pt, dy: 120pt, block(width: 250pt, {
    let rows = 9
    for r in range(rows) {
      block(spacing: 0pt, height: 26pt, width: 100%, stroke: (bottom: 0.6pt + rgb("#ffffff40")), {
        if r == 0 { set text(size: 7pt, weight: "bold", tracking: 0.1em, fill: rgb("#ffffffb0")); grid(columns: (60pt, 1fr, 60pt), align: horizon, inset: (top: 9pt), [CODE], [NAME], [STATUS]) }
        else { grid(columns: (60pt, 1fr, 60pt), inset: (top: 10pt, right: 14pt), rect(width: 70%, height: 5pt, fill: rgb("#ffffff50"), radius: 2pt), rect(width: 60% + (r * 3%), height: 5pt, fill: rgb("#ffffff30"), radius: 2pt), rect(width: 80%, height: 5pt, fill: if r == 3 or r == 6 { light } else { rgb("#ffffff50") }, radius: 2pt)) }
      })
    }
  }))
  #place(top + left, dx: 56pt, dy: 52pt, text(fill: white, size: 9pt, weight: "bold", tracking: 0.14em, "OPEN SOURCE · MIT LICENCE"))
  #place(bottom + left, dx: 56pt, dy: -64pt, block(width: 430pt, {
    text(font: display, fill: white, size: 46pt, weight: "bold", tracking: -0.01em, upper[Fabric MDM])
    v(16pt)
    rect(width: 46pt, height: 5pt, fill: light)
    v(14pt)
    text(fill: white, size: 13pt, [Open-source master data management as a Microsoft Fabric App: the successor to SQL Server Master Data Services, running in your own tenant, with the models, entities, members and history MDS teams already know.])
    v(22pt)
    text(fill: light, size: 9.5pt, weight: "bold", tracking: 0.14em, "WHITEPAPER · VERSION 2.1.0 · DECEMBER 2026")
  }))
]

#set page(paper: "a4", margin: (x: 62pt, top: 74pt, bottom: 70pt),
  header: context { if counter(page).get().first() > 2 {
    set text(size: 8pt, fill: muted, tracking: 0.12em)
    grid(columns: (1fr, auto), align: (left, right), [FABRIC MDM · WHITEPAPER], box(height: 8pt, width: 8pt, fill: dark))
    v(-4pt); line(length: 100%, stroke: 0.5pt + line-c)
  } },
  footer: context { if counter(page).get().first() > 1 {
    set text(size: 8pt, fill: muted)
    grid(columns: (1fr, auto), [Fabric MDM 2.1.0 · open source (MIT)], counter(page).display())
  } })
#counter(page).update(1)

// ---------- contents ----------
#page[
  #v(20pt)
  #text(font: display, size: 21pt, weight: "bold", upper[Contents])
  #v(4pt)
  #rect(width: 34pt, height: 4pt, fill: dark)
  #v(16pt)
  #show outline.entry.where(level: 1): it => { v(9pt); strong(it) }
  #outline(title: none, indent: 1.4em, depth: 2)
]

#pagebreak()
= Executive summary

Many organisations keep their customers, suppliers, products and reference lists in SQL Server Master Data Services (MDS). MDS is removed in SQL Server 2025, and Microsoft offers no successor. Teams moving to Microsoft Fabric need a governed, audited home for master data, close to the rest of their data.

*Fabric MDM* takes MDS's place. It is a Fabric App (built on Rayfin) that runs inside the organisation's own Fabric tenant, keeps master data in a Fabric SQL database, and publishes it to a Lakehouse next to the rest of the data. It keeps the MDS mental model (models, entities, attributes, members and history), so an MDS team does not have to relearn the domain. It is open source under the MIT licence.

#grid(columns: (1fr, 1fr), gutter: 12pt,
  textbox(title: "Design", [Administrators build models, entities, attributes, business rules and derived hierarchies in the app, at runtime, with no code and no redeploy.]),
  textbox(title: "Steward", [A fast, keyboard-friendly member grid with bulk edit and Excel paste, a detail form, lifecycle, and full history with rollback.]),
  textbox(title: "Govern", [Five roles, row scope, field access, approval with four eyes, lock and commit for period end, and every check on the server. Nothing is physically deleted.]),
  textbox(title: "Integrate", [A migration from MDS, import and export, numbered releases and model versions in the Lakehouse, notifications, and an API that runs through the same checks as the app.]),
)

#textbox(title: "For decision makers", [
  #grid(columns: (auto, 1fr), column-gutter: 14pt, row-gutter: 7pt,
    [*Who it helps*], [MDS teams moving to Fabric: stewards, administrators, approvers, and the systems that read and write master data.],
    [*What it needs*], [A Fabric capacity larger than F2, one workspace and one owner account (ideally a service account) per environment, and a workstation with Node.js 22.13+, PowerShell 7 and git to deploy.],
    [*What it costs*], [No licence fee. Running costs are the Fabric capacity and licences the organisation already has.],
    [*Where the data lives*], [In the organisation's own Fabric workspace: a SQL database and a Lakehouse. No hosted service, no third party.],
    [*How mature it is*], [Releases 1.0 to 1.3 are deployed and verified on a Fabric dev workspace. 2.0 (MDS parity) and 2.1 (MDS rules) are built and tested locally; their end-to-end check on dev is the last step. The 100,000-member load test and the restore rehearsal still wait for a production-like workspace. Rayfin and Fabric Apps are in preview.],
  )
])

#grid(columns: (1fr, 1fr, 1fr), gutter: 14pt,
  textbox(fact("5", [roles, granted per model or entity and limited by row scope])),
  textbox(fact("1", [path to the database: the app's Functions, which the API uses too])),
  textbox(fact("0", [members physically deleted: every change is a new version])),
)

= Fabric MDM at a glance

== Why a successor to MDS
MDS gave SQL Server teams a place to keep master data under control: a model designer, a web UI for stewards, versions, business rules and subscriptions. With MDS gone from SQL Server 2025 and Talend MDM at end of life since December 2024, the free, in-tenant option has disappeared. Commercial MDM products quote per deal and often run outside the customer's tenant.

Fabric MDM aims at that gap. It competes on four things: no licence fee, data that stays in the customer's tenant, the familiar MDS nouns, and governed reads and writes with auditable history. Its first goal is the *MDS lift-and-shift*: an MDS team moves over without missing what it used. Golden-record MDM (matching and merging records from several source systems) is planned for 3.0 and not claimed before.

== The words it uses
#tbl(columns: (0.8fr, 2.6fr),
  th[Word], th[Meaning],
  [*Model*], [A business area, such as _Customers_ or _Products_. It holds entities.],
  [*Entity*], [A list of records inside a model, like a table, such as _Customer_ or _Supplier_.],
  [*Attribute*], [A field of an entity: text, number, decimal, date, yes/no or a reference.],
  [*Member*], [One record of an entity, with a code, a name, a status and its attribute values.],
  [*Reference entity*], [A controlled lookup list, such as _Region_ or _Country_, that other attributes point to.],
  [*Change request*], [A proposed create, update or status change that waits for an approver.],
  [*Business rule*], [A condition with actions on an entity: a check that refuses or warns, a default, or a derived value.],
  [*Derived hierarchy*], [A tree built from reference attributes, such as _Product_ under _Subcategory_ under _Category_.],
  [*Release*], [A numbered, read-only snapshot of an entity or a hierarchy, published to the Lakehouse.],
  [*Model version*], [A numbered commit of a whole model: one release of every entity and hierarchy, taken together.],
)

== Five roles
#tbl(columns: (0.8fr, 2.6fr),
  th[Role], th[What they get],
  [*Steward*], [The member grid: search, filter, sort, edit many cells and *Save all*. A detail form with lifecycle and full history, and *Restore this version*.],
  [*Administrator*], [The designer for models, entities, attributes, scope dimensions, business rules and hierarchies, the *Changes need approval* switch, and the Security screen for roles, field access and owners. A model administrator also locks and commits the model.],
  [*Approver*], [An inbox of change requests in their scope, with the diff, comments, and approve or reject, one at a time or a selection.],
  [*Requestor*], [Submits changes on approval entities, edits or withdraws an open request, and follows it under *My requests*.],
  [*Read-only*], [Looks up members. No changes, and no pending values.],
)

#shot("../images/member-grid.png", [The member grid: three edited cells waiting for *Save all*, with the row count and the *Discard* button.])

= Capabilities

This chapter lists what the app does, area by area. Each area was built in its own phase, with a design spec in `docs/superpowers/specs`.

== Designer
Administrators build the data model in the app, with no code and no redeploy. Each model becomes a SQL schema and each entity a real table; the app generates the DDL from validated metadata.

#tbl(columns: (0.9fr, 2.3fr),
  th[Function], th[What it does],
  [Models and entities], [Create business areas and the lists inside them, with owners per model and entity.],
  [Attributes], [Text, number, decimal, date, yes/no or reference, with length, precision, mandatory and default value.],
  [Reference entities], [Lookup lists, and reference attributes that point to them.],
  [Scope dimensions], [Up to three attributes per entity (for example _Region_) that limit which members a role grant covers.],
  [Approval switch], [*Changes need approval* per entity: with it on, saves become change requests and members hold only approved values.],
  [Attribute changes], [Change required, size and default; sizes only grow. Retire an attribute to hide it everywhere while keeping its values and history, and restore it later.],
  [Business rules], [Conditions and actions per entity (see below).],
  [Hierarchies], [Derived hierarchies over reference attributes (see below).],
)

== Members and the grid
Stewards work in a split view: the member grid on the left, the selected member on the right.

- Search by code or name, filter by status, sort and page through large lists. The grid shows the member total and loads at most 5,000 rows.
- Lifecycle: draft, active, inactive, blocked and retired. Nothing is physically deleted.
- Edit many cells, then *Save all* in one batch; each failed cell shows its own error and the rest are saved. Paste a block from Excel, including German number formats such as `1.234,50`.
- If someone else saved the member first, the save is refused instead of overwriting their change.

== Change requests
#flow(chip[Steward edits], chip[Change request], chip[Inbox: Waiting for me], chip[Diff + comments], last[Approve or reject])
#v(6pt)
On an approval entity, saves from the form, the grid, an import or the API become change requests. Approvers see the diff of current and proposed values, comment, and decide one request or a selection. No one approves their own request, and moving a member between regions needs an approver who covers both regions. A requestor can edit or withdraw an open request; a member has at most one open request at a time.

#shot("../images/change-request-detail.png", [A pending update request: payment terms change from Net 30 to Net 60, with a comment and the *Approve* and *Reject* buttons.])

== History and rollback
Every save writes a new version with who, when, through which channel (`ui`, `grid`, `import`, `api`, `rollback`) and what changed. *Restore this version* shows what would change and asks for confirmation. A rollback is a new change, checked like a normal edit: saved at once on a direct entity, a change request on an approval entity. If the user cannot write one of the fields, the whole rollback is refused.

== Import and export
#flow(chip[Excel or CSV], chip[Map columns], chip[Checked preview], chip[Duplicates flagged], last[Save or request])
#v(6pt)
#tbl(columns: (0.9fr, 2.3fr),
  th[Function], th[What it does],
  [Import], [`.xlsx` (first sheet) or UTF-8 CSV. Columns are mapped to attributes by code or name. The preview runs the same checks as a normal save. Failed rows are skipped and can be downloaded with an _Error_ column. Blank cells never clear a value.],
  [Limits], [Up to 10,000 rows on a direct entity. On an approval entity every row becomes a change request in one inbox batch, at most 500 rows per file.],
  [Export], [The current filter and sort to CSV or Excel, with a _Version_ column. On a later import, a row changed since the export fails with a conflict instead of overwriting.],
)

== Duplicate rules
Administrators set up to 10 rules per entity. A rule combines up to 5 fields, each compared _Exact_, _Ignore case and punctuation_ or _Similar_ (85% similarity by default). The member form lists *Possible duplicates*, and the import preview flags matching rows. Duplicates are flagged, never blocked, and only among members the user can read.

== Business rules
Administrators define rules per entity in the Designer, from dropdowns rather than a formula language: an optional condition (comparisons combined with _all_, _any_ and _not_), then-actions and else-actions, a severity and an optional message. Actions check (required, not valid, compare, length, pattern), fill a default, or derive a value.

- Every create and every change of name or values runs the enabled rules, on every path: form, grid, import, change request, API and migration.
- An *error* rule refuses the save. A *warning* rule saves and keeps the issue on the member, so the grid's *Has warnings* filter becomes the worklist MDS teams know as "validation failed".
- *Validate all* re-checks every member after the rules change; the Designer and the grid say when rules changed since the last run.
- Issues on fields the caller may not read are masked, with no rule name.

== Derived hierarchies
#flow(chip[Leaf entity], chip[Reference levels], chip[Optional recursive top], last[Tree, export, release])
#v(6pt)
A model administrator picks a leaf entity and then reference attributes bottom up, for example _Product_ → _Subcategory_ → _Category_; levels may cross models, and the top level may be recursive, such as a category tree. Everyone who can read every level browses it as a tree in the model's navigation: children load on expand, a page at a time, and members without a visible parent sit under _(none)_. The tree exports to CSV or Excel, reads through `getHierarchyChildren` and `readHierarchy`, and publishes as a release of its own.

== Lock and commit
#flow(chip[Lock the model], chip[Validate all], chip[Fix], last[Commit a version])
#v(6pt)
For period end, a model administrator locks the whole model with an optional note. A banner shows on every page of the model, and everyone else's member writes (form, grid, import, rollback, change-request submit and approve) are refused, while administrators fix the data. Rejecting a request stays allowed.

*Commit* checks that no member has warnings and that every entity with rules is fully validated since its last rule change. It then publishes every entity and hierarchy as one numbered *model version* with an optional label, and unlocks. A refused commit lists every reason at once and writes nothing. Releases that belong to a version are never pruned, so a period's figures stay reproducible.

== Migration from MDS
`npm run ops -- mds migrate --pkg <file>` reads an MDS model deployment package (`MDSModelDeploy createpackage … -includedata`) and converts the model, its entities, attributes, domain attributes, business rules, derived hierarchies and leaf members. Without `--apply` it only shows the plan and a report of what it cannot migrate; with `--apply` it loads everything through the normal Functions, so every member gets the usual checks, history and audit. Re-running the same package changes nothing. Migrated checks arrive as warnings, so old data that breaks a rule is flagged instead of stopping the run; a rule Fabric MDM cannot express is reported with its MDS text and the reason.

== Publication to the Lakehouse
#flow(chip[Publish or commit], chip[Release in `pub` schema], chip[OneLake mirroring], last[Lakehouse table])
#v(6pt)
An administrator presses *Publish* to create a numbered, read-only release of an entity's active members (or of a hierarchy), without sensitive attributes. The release lands in the SQL table `pub.<model>_<entity>` or `pub.<model>_<hierarchy>`; Fabric mirrors the database to OneLake, and a schema shortcut shows it in the Lakehouse `mdm_publication` as `mdm_pub.<model>_<entity>`, usually within a minute. The `releaseNumber` column ties Lakehouse rows to the release listed in the app, and `pub.ModelVersion` joins each model version to its releases.

== API
Other systems read and write master data through the same Functions the app uses, under the same roles, row scope, field access, approval and history. There is no separate API service.

#tbl(columns: (0.9fr, 2.3fr),
  th[Topic], th[How it works],
  [Sign-in], [A delegated Entra token of a dedicated integration account (`Item.Execute.All`), exchanged by the Rayfin TypeScript SDK. Service principals are not supported by the platform yet.],
  [Read], [`queryMembers`, paged up to 500 rows, with a `modifiedAt` watermark for changes since the last run; `getHierarchyChildren` and `readHierarchy` for hierarchies.],
  [Write], [`updateMembers`, or `submitChangeRequests` on approval entities, up to 500 rows per call with a result per row. Writes show in history under the channel `api`.],
  [Errors], [Validation problems come back as results with a code per field (`conflict`, `forbiddenField`, `approvalRequired`, `locked` and others), each with an English template and parameters for a later translation. Refusals are thrown and keep their message on Fabric.],
)

== Operations CLI
#block(breakable: false)[
Administrators run an environment with `npm run ops -- …` from `app/`, signed in with the Rayfin CLI's cached account.

#tbl(columns: (1.6fr, 2fr),
  th[Command], th[What it does],
  [`config export` / `config import`], [Promote configuration (and optionally reference data) from dev to test to prod; the import is a dry run by default and only adds.],
  [`retention show|set|run`], [How long to keep old versions, closed requests, the security log, releases and outbox events; `run` is a dry run unless `--apply`.],
  [`jobs show|run|enable|disable`], [The job runner: state, a run of what is due, and switching a job on or off.],
  [`outbox retry`], [Moves dead outbox deliveries back to pending.],
  [`alerts check`], [Emails global administrators about calls that failed with an internal error; run by the jobs' scheduled task.],
  [`mds migrate`], [Converts an MDS deployment package and, with `--apply`, loads it.],
)
]

#pagebreak()
= Jobs, events and notifications

Since 1.2, Fabric MDM tells approvers about requests within minutes and operators about failures. Two foundations carry it:

#grid(columns: (1fr, 1fr), gutter: 12pt,
  textbox(title: "Transactional outbox", [Every change leaves an event row, written in the same transaction as the change. No event is lost, and none is sent for a change that rolled back.]),
  textbox(title: "Job runner", [One Function, `runJobs`, runs whatever is due: it hands outbox events to their handlers and applies retention once a day.]),
)

== The outbox
Each member change that adds a history version (including create, status change, import and rollback), each change request step (submitted, updated, withdrawn, decided, commented) and each publish writes exactly one event to `mdm.Outbox`. If writing the event fails, the whole change rolls back.

Events carry *keys only*: model, entity, member, request, version, who and channel, never attribute values. Sensitive attributes and row scope cannot leak through the outbox; a handler that needs values reads them through the normal access checks for its recipient.

Change requests notify approvers and requesters by email and post to a Teams channel per model, through an Eventstream and Fabric Activator; model administrators switch it on per model, and bulk actions send one summary. Messages carry names and links, never values. Model events (locked, unlocked, committed) and hierarchy releases go to the Eventstream for downstream use.

Delivery is tracked per handler. A handler that fails is retried after 1, 5, 15 and then every 60 minutes; after 10 attempts its delivery is *dead* and stays until an administrator retries it. Other handlers are not affected, so a failing alert never resends an email. Handlers see each event at least once and must tolerate a repeat.

== The job runner
#flow(chip[Scheduled task], chip[`ops jobs run`], chip[`runJobs` Function], chip[Lease per job], last[Outbox, then retention])
#v(6pt)
#tbl(columns: (0.8fr, 0.8fr, 2.2fr),
  th[Job], th[Runs], th[Does],
  [`outbox`], [every call], [Hands every new event to the registered handlers, such as notifications.],
  [`retention`], [once a day], [Applies the administrator's retention policies.],
)

A run stops starting work after about 200 seconds, inside the 240-second Function limit; a job that stopped there is `partial` and continues on the next call. A lease per job means two runs never work on the same job. One job's failure is recorded and the next job still runs; the call then fails with `Jobs failed: <names>`, so the scheduler marks the run failed.

Global administrators see on the home page when each job last started, with a warning when one is overdue.

== What starts it
Fabric's own schedules and pipelines were the first choice. A spike on the dev workspace showed that neither can call a Rayfin app's Functions:

#tbl(columns: (1.3fr, 2.2fr),
  th[Trigger], th[Result],
  [Fabric scheduler on the Functions item], [Does not work: every run fails in 0 s with _This feature is not supported_, before the Function runs.],
  [Pipeline Functions activity], [Does not work: refused with _Missing required header_; Rayfin Functions accept calls only through the app's own endpoint.],
  [Ops CLI on a scheduled task], [*Works.* The call arrives as the signed-in account, with its email and a stable Rayfin user id.],
)

So the jobs run from a scheduled task (Windows Task Scheduler or cron) that calls `npm run ops -- jobs run` every 5 minutes, as an account that is a global administrator in MDM. It is a plain administrator call, with the same authorization and audit as any other. `jobs show` reports each job's last start, outcome and result, and the outbox counts by state.

#textbox(title: "What operators need to know", accent: danger, [
  The task depends on the account's cached Rayfin CLI sign-in (or a token given to it). If the sign-in expires or conditional access asks for an interactive login, jobs stop until someone signs in again. Check the last start time in `jobs show`. This is revisited when Rayfin offers app-level schedules or service-principal sign-in.
])

== Retention categories
#tbl(columns: (0.9fr, 1.6fr, 1.4fr),
  th[Category], th[Deletes], th[Never deletes],
  [`history`], [Member versions older than the cutoff], [A member's latest version],
  [`changeRequests`], [Decided and withdrawn requests, with their comments], [Pending requests, and requests a kept version refers to],
  [`securityLog`], [Security log entries older than the cutoff], [—],
  [`releases`], [Older entity and hierarchy releases: their rows in the `pub` table and the release itself], [Each entity's and hierarchy's latest release, and every release of a model version],
  [`outbox`], [Delivered events; *on by default, 30 days*], [Pending and dead events],
  [`attachments`], [Files on decided and withdrawn requests], [Files on open requests],
)
Everything else is kept forever until an administrator sets a policy (30 to 36,500 days). Pruning releases also removes attributes that were published before they were made sensitive, except from each entity's latest release.

= Architecture

== Approach: real tables, reached only through Functions
Rayfin builds its own database schema from TypeScript classes at deploy time, and its data policies support only simple equality checks. That fits neither runtime-designed entities nor fine-grained security. An early spike confirmed it, so Fabric MDM uses Rayfin for *hosting, Entra sign-in and the Functions runtime*, and keeps master data in its own SQL database, reached only through its Functions.

#let band(title, items, fill: box-bg, color: ink, sub: muted, stacked: false) = block(fill: fill, stroke: if fill == white { 0.6pt + line-c } else { none }, radius: 6pt, inset: (x: 14pt, y: 11pt), width: 100%, below: 6pt, breakable: false,
  if stacked { text(font: display, weight: "bold", size: 8.6pt, tracking: 0.06em, fill: color, upper(title)); v(2pt); text(size: 8.4pt, fill: sub, items) }
  else { grid(columns: (98pt, 1fr), align: (left + horizon, left + horizon),
    text(font: display, weight: "bold", size: 8.6pt, tracking: 0.06em, fill: color, upper(title)),
    text(size: 8.8pt, fill: sub, items)) })
#block(breakable: false, {
  grid(columns: (1fr, 1fr), gutter: 6pt,
    band("Browser", [React 19 frontend: member grid (AG Grid Community), designer, inbox, security], stacked: true),
    band("Other systems", [Integrations via the Rayfin SDK; the ops CLI and its scheduled task], stacked: true))
  band("Rayfin", [Hosting of the Fabric App, Entra sign-in (Fabric SSO), Functions runtime (240 s per call)], fill: white)
  band("Functions", [Role, row scope and field checks · typed query layer · validation · DDL from metadata · history · approval · outbox · jobs], fill: dark, color: white, sub: rgb("#d8ecea"))
  grid(columns: (1fr, 1fr, 1fr), gutter: 6pt,
    band("mdm schema", [Metadata, rules, hierarchies, roles, change requests, history, releases, model versions, outbox, jobs], fill: tint, stacked: true),
    band("Model schemas", [One SQL table per entity, one column per attribute], fill: tint, stacked: true),
    band("pub schema", [Published releases, one table per entity or hierarchy; model versions], fill: tint, stacked: true))
  band("Fabric", [Fabric SQL database `mdm` → OneLake mirroring → Lakehouse `mdm_publication` (shortcut `mdm_pub`)], fill: white)
})

Every Function resolves the caller from the host-verified identity, loads their role assignments and field rules, checks entity access, and builds a parameterized query with row-scope predicates that returns only permitted columns. Writes validate against metadata and write the entity row, its history version and its outbox event in one transaction. Identifiers are checked against a strict pattern and bracket-quoted; values are always parameters.

== Stack
#tbl(columns: (0.9fr, 2.3fr),
  th[Layer], th[Technology],
  [Frontend], [React 19, Vite, Tailwind v4, AG Grid Community, lucide icons; the *Title Block* design system, rebrandable per client (name, logo and accent colour).],
  [Functions], [TypeScript user data functions on the Rayfin SDK; `mssql` to the database with the app's Entra token.],
  [Database], [Fabric SQL database when deployed; SQL Server locally. Plain numbered migrations, run by the app on its first call.],
  [Local development], [rayfin-local and a local SQL Server: nothing touches Fabric. Unit and integration suites run there; a Fabric suite verifies a deployment.],
  [CI], [GitHub Actions for lint, unit and frontend tests; the Rayfin SDK pinned to 2.1.0.],
)

== Environments
One Fabric workspace per environment (dev, test, prod), each with its own app item, SQL database, Lakehouse, secrets and first administrator. Nothing is shared. Configuration moves one way, dev to test to prod, with `ops config export` and `config import`, keyed by codes rather than ids. A deployment is `npm run fabric:setup`, `npx rayfin up`, three secrets and the Lakehouse shortcut; the first sign-in migrates the database and makes the first administrator.

#pagebreak()
= Security model

Master data never goes straight from the browser to the database.

#tbl(columns: (1fr, 2.2fr),
  th[Protection], th[How],
  [Functions only], [The Functions are the only path to the database. They run as the app's own identity; users get no database permission.],
  [Server-side checks], [Every call is checked on the server: role, entity, row scope and field rules. The UI only hides what the server would refuse anyway.],
  [Roles and scope], [Five roles, granted per model or entity and limited by up to three row-scope dimensions. Field access per role; sensitive fields stay hidden until access is granted.],
  [Delegated administration], [A model administrator manages roles for their own model only. Owners per model and entity, and a log of every security change.],
  [Stable identity], [Roles are granted by email and bound to the person's Rayfin user id on first sign-in, so they follow the person across email changes.],
  [Four eyes], [No one approves their own request; a move between scopes needs an approver who covers both.],
  [Lock], [While a model is locked, the server refuses every member write by anyone but a model administrator, on every path, in the same transaction as the write; a write cannot slip in between the check and the lock.],
  [No existence oracle], [A member or request the caller may not see gives the same answer as one that does not exist.],
  [Private pending changes], [Only the requester, approvers in scope and administrators see pending values. Readers never do.],
  [Append-only history], [Rollback adds a version; nothing is overwritten. Old versions go only through a retention policy, and never a member's latest version.],
  [Outbox], [Events carry keys only, so the outbox cannot leak values the recipient may not read.],
  [Jobs], [`runJobs` and the job commands need a global administrator; enabling, disabling and retrying are logged in the security log.],
)

#textbox(title: "OneLake ignores MDM security", accent: danger, [
  Fabric SQL databases mirror every table to OneLake, ignoring SQL permissions, MDM roles and masking. Anyone with read access to the workspace or the database item can read every column, sensitive attributes included. Give end users *no role on the workspace* and share the app item instead. Published releases leave out sensitive attributes, but keep attributes that a field rule hides only from some roles.
])

= Operations and data

#tbl(columns: (0.9fr, 2.3fr),
  th[Topic], th[How it is handled],
  [Identity], [The Functions connect as the owner of the app item. Deploy prod with a dedicated service account; the operations guide covers what to do when the owner leaves.],
  [Backup], [Fabric backs up the database automatically: full weekly, differential every 12 hours, log about every 10 minutes. RPO about 10 minutes; point-in-time restore up to 35 days. A restore creates a new database next to the old one, and a runbook repoints the app.],
  [Monitoring], [The app's telemetry (`rayfin telemetry query`), member history with channels, the security log, change request batches and release numbers. Internal errors show a support reference.],
  [Retention], [Per-category policies with a dry run, applied daily by the job runner.],
  [Period end], [Lock, *Validate all*, fix, commit: the procedure is in the operations guide.],
  [Promotion], [Configuration export and import between environments; roles and owners stay per environment.],
)

= Limitations

- Fabric MDM runs on a Fabric dev workspace and is not yet declared production-ready: the 100,000-member load test and the restore rehearsal are written up but not yet run on a production-like environment. Rayfin and Fabric Apps are in preview.
- Jobs run from a scheduled task on a machine, as a named administrator account with a cached sign-in; they stop when that sign-in needs an interactive login. Fabric's schedulers cannot call the app yet.
- API access needs a delegated integration account; service principals are not supported.
- The member grid loads at most 5,000 rows; duplicate checks look at most at 50,000 members per entity.
- No admin screens for retention, jobs or configuration promotion; the ops CLI covers them.
- One approval step per request, and rollback per member only.
- Business rules cover one entity's own values: no formula language, no lookups through references and no MDS "external actions" (workflows, mail).
- Derived hierarchies only: no MDS explicit hierarchies, collections or consolidated members.
- The MDS migration reads deployment packages (model, business rules, leaf members, derived hierarchies). Rules for uniqueness, generated values, changed values, workflows and scripts, file attributes, subscription views and security are not migrated.
- Lock is per whole model; versions are the published releases, not editable copies of the data.
- The UI is in English.

#pagebreak()
= Where it goes next

The plan is in `docs/superpowers/specs/2026-12-14-roadmap-design.md`. The order follows the code's dependencies: production readiness and notifications first, then MDS parity, then golden records. Release contents are planning aims, not promises.

#tbl(columns: (0.75fr, 2.5fr, 0.6fr),
  th[Release], th[What], th[State],
  [1.1 Production-ready], [CI, indexes, stable identity, grid and import scale fixes, support references.], [Built],
  [1.2 Never miss a change], [Outbox and job runner, email and Teams notifications, alerts, attachments, indexed search, message codes. Service principals are blocked by the platform.], [Released],
  [1.3 Prove it], [Retire, restore and change attributes; job visibility; deployed and verified on dev.], [Released],
  [2.0 MDS parity], [Migration from MDS (model, members, hierarchies), business rules with *Validate all*, derived hierarchies, lock and commit with model versions.], [Built; dev check open],
  [2.1 MDS rules], [The MDS migration converts business rules too.], [Built; dev check open],
  [Go-live gate], [Load test at 100,000 members, restore rehearsal, notifications end to end, service account and an always-on host, on a production-like workspace.], [Waits for a workspace],
  [3.0 Golden record], [Matching, merging and survivorship across source systems, with match-pair review for stewards; heavy matching in a Fabric notebook.], [Planned],
)

Unscheduled until someone needs them: explicit hierarchies and collections, multi-step approval, admin screens for retention and promotion, OneLake catalog endorsement, read-only agent access (MCP) and a German UI.

Out of scope for the next twelve months: data enrichment, profiling and quality scorecards beyond duplicate flags, an Excel add-in, own hosting or SaaS, and two-way OneLake sync.

#v(1fr)
#align(center, block(width: 70%, {
  text(font: display, size: 14pt, weight: "bold", fill: dark, "Fabric MDM")
  v(4pt)
  text(size: 8.5pt, fill: muted, [Open source under the MIT licence. Microsoft Fabric and SQL Server are trademarks of Microsoft. Screenshots show fictional sample data.])
}))
