# Operating Fabric MDM

How to run an environment once it is deployed ([deploy.md](deploy.md)): who the app runs as, backups and restores (B-27), where to look when something goes wrong (B-28), and how long data is kept (B-18). Configuration promotion between environments (B-31) is in [new-client.md](new-client.md#4-load-the-configuration).

All commands run from `app/`. The ops CLI (`npm run ops -- …`) talks to the active deployment in `rayfin/.deployments.json`; add `--deployment <name>` to pick another. It signs in with the Rayfin CLI's cached account. Most commands need a **global administrator** (an `administrator` role on no particular model).

## Identity

The deployed Functions connect to the SQL database as **the owner of the app item**: the account that ran the first `rayfin up`. That account owns every schema and row the app creates ([deploy.md](deploy.md#who-the-app-runs-as)).

- **Deploy prod with a dedicated service account**, not a person's account. Create an Entra account for the environment (for example `svc-mdm-prod@contoso.com`), give it a Fabric licence and the workspace Admin role, sign in the Rayfin CLI as that account and run the deploy. Keep its credentials in your vault.
- **When the owner leaves**, the app keeps running until the account is disabled; then every call fails. Before that happens, have the new owner run `npx rayfin up … --allow-takeover`. Takeover changes the app's identity, so agree it with the product owner and run the Fabric suite afterwards.
- MDM roles are separate from the identity: the owner account has no MDM rights unless someone grants them.
- **Roles follow the person, not the email address.** Roles are granted by email; the person's first sign-in binds them to their Rayfin user id. After that, an email change keeps their roles (the grant shows the new address), and someone who later gets the old address does not inherit them. To move roles to a different person, revoke and grant again.

## Backup and restore (B-27)

Fabric backs up the SQL database `mdm` automatically:

| | |
|---|---|
| Full backup | weekly |
| Differential | every 12 hours |
| Transaction log | about every 10 minutes |
| Point-in-time restore window | 7 days by default, up to 35 days |
| **RPO** | about 10 minutes |
| **RTO** | the restore time plus about 15 minutes to repoint the app (an estimate; not measured) |

**Raise the window for prod** to 35 days: in the Fabric portal open the SQL database `mdm` → Settings → Backup retention.

Availability is that of the Fabric capacity and region; the app adds no redundancy of its own.

### Restore runbook

A restore always creates a **new** database next to the old one; nothing is overwritten.

1. In the Fabric portal open the SQL database `mdm` → **Restore database**, pick the point in time and a new name, for example `mdm_restored_0612`. Wait until it is online.
2. Point the app at it. The server name stays the same:
   ```powershell
   'mdm_restored_0612' | npx rayfin secret set MDM_SQL_DATABASE --stdin
   npx rayfin up --workspace-id <workspace GUID> --item-name fabric-mdm
   ```
3. Re-create the Lakehouse shortcut against the new database. It is safe to rerun:
   ```powershell
   npm run fabric:setup -- --workspace-id <workspace GUID> --shortcut
   ```
   If the shortcut still points at the old database, delete `mdm_pub` in the Lakehouse first (it holds no data of its own), then rerun.
4. Verify: `npm run test:fabric` on a non-prod environment, or on prod sign in, open a few members and their history, and check `npm run ops -- retention show`.
5. Once you are sure, delete the old database.

### Restore rehearsal

Rehearse on a production-like test environment before prod goes live, and again after a change to the restore steps. Use the runbook above and time each step with a stopwatch: the restore itself (step 1), repointing and `rayfin up` (step 2), the shortcut (step 3), the check (step 4). RTO is the total; RPO is the gap between the last change you made before picking the point in time and the newest change you find in the restored database.

Results (nothing rehearsed yet). As with the load test, a rehearsal on the dev workspace would be indicative only; the production proof is the go-live gate of [the roadmap](superpowers/specs/2026-12-14-roadmap-design.md).

| Date | Capacity | Database size | RPO | RTO | Steps that surprised |
|---|---|---|---|---|---|
| not yet run | | | | | |

### Export-based backup

For a copy outside Fabric, or to rebuild an environment from scratch:
- the configuration: `npm run ops -- config export --out mdm-config.json --with-reference-data` (models, entities, attributes, field rules, duplicate rules, business rules, hierarchies and reference members);
- the members of each entity: **Export** in the member grid (CSV or Excel).

This does not include history, change requests, roles or the security log.

## Load test

`app/packages/tests/src/fabric/load.fabric.test.ts` measures the app at scale against a deployment and prints a table with p50, p95, count, members and capacity:

| Steps | Runs | Must be |
|---|---|---|
| First page, prefix search, match-anywhere search (`*4711`), status filter, optionally a scoped caller's first page | 20 each | p95 at most 2,000 ms |
| `previewImport` of 500 rows, with one and with two duplicate rules | 20 each | printed only |
| *Validate all* with a pattern rule, over all members | 1 | printed only |
| Expand a hierarchy node | 20 | printed only |
| Full hierarchy export (`readHierarchy`, 500 rows per page) | 1 | printed only |
| Publish the entity; commit the model | 1 each | under 240,000 ms, the Function limit |

The steps are in `app/packages/tests/src/load.ts`. The integration tests run the same steps with 600 members, so the load test cannot break unnoticed.

```powershell
$env:MDM_LOAD_MEMBERS = '100000'   # without it the test is skipped
$env:MDM_CAPACITY = 'F64'          # printed as given; record the real capacity SKU
npm run test:fabric -- load
```

- Run it on a production-like test environment only, never on prod. It creates the model `load_<yyyymmdd>` and **leaves it behind**, like the verify suite does; delete it in the app when you are done. Seeding 100,000 members takes a while (500 rows per call), and so does the full export: about 200 calls, each of which builds the whole tree.
- The scoped-caller row needs a second identity: set `MDM_SCOPED_EMAIL` and `MDM_SCOPED_ENTRA_TOKEN` for an account that is not an administrator. The test grants it read-only on region `R1` and signs in as it. Without both, that row is left out.
- If a p95 is over 2,000 ms, record the numbers below and stop; tuning is a separate task.

Results (not yet run). A dev-workspace run on a Trial capacity for 1.3 was interrupted on 2026-12-15 while seeding and then skipped; it may have left a partly seeded model `load_20261215` on dev. Results from a dev workspace would be indicative only: the production proof is the go-live gate of [the roadmap](superpowers/specs/2026-12-14-roadmap-design.md).

| Date | Capacity | Members | Step | p50 | p95 | Count |
|---|---|---|---|---|---|---|
| not yet run | | | | | | |

## Observability (B-28)

| Question | Where to look |
|---|---|
| Did a call fail, and why? | The app's telemetry: `npx rayfin telemetry query` (below). Telemetry must stay enabled in `rayfin.yml`; turning it off deletes it |
| Who changed this member, and from where? | Member → **History**. Each version has the user, time and channel (`ui`, `grid`, `import`, `api`, `rollback`) |
| Who changed a role, field rule or retention policy? | **Security** → security log (`getSecurityLog`) |
| What happened to an import or batch? | On approval entities, **Change requests** for that batch (`listChangeRequests` with `batchId`); otherwise the members' history, channel `import` or `grid` |
| What is in the Lakehouse? | The entity's **Releases** list; each release has a number, time and row count |

**Correlating.** Every telemetry row of one call shares an `operation_Id`, and `operation_Name` is the Function. Imports and batch approvals share a `batchId` across their change requests and history versions. A release number links the UI list to the `releaseNumber` column of the Lakehouse table.

**A user's error reference.** An internal error in the UI ends with `Reference: <id>`. The reference is the Rayfin invocation id of the failed call. Look it up with the "Everything for one call" query below, using the reference as the `operation_Id` (if no rows come back, search `message` or `customDimensions` for the id instead). The envelope field name (`invocationId`) and that the telemetry id matches are taken from the SDK types and are not yet confirmed: check both on the first Fabric deploy. Refusals (permission, validation) never show a reference.

**Sample queries** (results arrive 2 to 3 minutes after the call):

```powershell
# Errors in the last hour; the real error is error_message inside message
npx rayfin telemetry query "traces | where severityLevel >= 3 | project timestamp, operation_Name, operation_Id, message | order by timestamp desc | take 20" --timespan PT1H --json

# Calls, failures and 95th percentile duration (ms) per Function over 6 hours
npx rayfin telemetry query "requests | summarize calls=count(), failed=countif(success == false), p95=percentile(duration, 95) by name | order by p95 desc" --timespan PT6H

# Everything for one call
npx rayfin telemetry query "union traces, requests | where operation_Id == '<operation_Id>' | order by timestamp asc" --timespan P1D --json
```

Functions time out after 240 seconds. A first call after a deploy is slower, because it migrates the database.

**Alerts (E4b).** `npm run ops -- alerts check` looks for calls that failed with an internal error in the last hour (refusals do not count; publication failures do) and hands them to `raiseAlerts`, which emails every global administrator through the notification Eventstream ([deploy.md](deploy.md) step 9): for example "3 failed calls in Fabric MDM: publishEntity". Each call is reported once, however often the check runs. The message names the Functions only; find the error with the "Errors in the last hour" query above. The scheduled task of deploy.md step 8 runs the check after the jobs. Without the Eventstream the check records the failures and sends nothing. Telemetry comes from the Rayfin CLI's active deployment. With access to the app's Application Insights resource, an Azure Monitor alert rule on the same query is the better choice.

## Retention (B-18)

By default the app keeps everything. A global administrator can set how long to keep each category:

| Category | Deletes | Never deletes |
|---|---|---|
| `history` | Member versions older than the cutoff, including import versions | A member's latest version |
| `changeRequests` | Approved, rejected and withdrawn requests older than the cutoff, with their comments and files | Pending requests, and requests a kept version refers to |
| `securityLog` | Security log entries older than the cutoff | — |
| `releases` | Published entity and hierarchy releases older than the cutoff: their rows in the `pub` table and the release itself | Each entity's and each hierarchy's latest release, and every release of a model version (E12) |
| `outbox` | Delivered outbox events older than the cutoff. **On by default: 30 days** | Pending and dead events |
| `attachments` | Files on requests closed before the cutoff (the request and its comments stay) | Files on pending requests |

Marking an attribute sensitive removes its values from every published release at once and for good; there is no need to prune or publish again. It does not reach:

- copies already taken out of the Lakehouse;
- old files that OneLake keeps for a while after a change;
- releases of a hierarchy that was deleted or stopped using the attribute before it was marked: its parents stay, because releases don't record the definition they were built from. The same holds for the upgrade to 2.2, which clears attributes that are already sensitive: releases of hierarchies deleted before it keep their parents too;
- backups: after restoring to an earlier point, mark the attribute again.

If a hierarchy's definition was changed to use the attribute, releases built with the earlier definition lose their parents too, although those came from another attribute: releases don't record their definition. If you still need them, copy them out before you mark the attribute.

In a hierarchy that steps over the same entity more than once, the parents of all that entity's rows are cleared, not only those from the sensitive attribute.

```powershell
npm run ops -- retention show                     # the current policies
npm run ops -- retention set history 730          # keep 2 years (30 to 36500 days)
npm run ops -- retention set releases 365         # keep a year of releases
npm run ops -- retention set securityLog off      # keep forever again
npm run ops -- retention run                      # dry run: what would be deleted
npm run ops -- retention run --apply              # delete
```

Every policy change and every real run goes to the security log. A run deletes in batches and stops after about 200 seconds with "not complete"; run it again to continue.

**Scheduling.** Retention runs once a day as a job; see [Jobs](#jobs).

## Jobs

The `runJobs` Function does the work nobody should have to start by hand. Call it every 5 minutes; it runs what is due:

| Job | Runs | Does |
|---|---|---|
| `outbox` | every call | Hands every new outbox event to the registered handlers (notifications and alerts, from 1.2). Without handlers, events are simply marked done |
| `retention` | once a day | Applies the retention policies above |

Each member change that adds a history version, each change request step and each publish writes one **outbox event** in the same transaction, so no event is lost and none is sent for a change that was rolled back. Events carry keys only (model, entity, member, request, version, who, channel), never attribute values. A handler that fails is retried after 1, 5, 15 and then every 60 minutes; after 10 attempts its delivery is **dead** and stays until someone retries it. Other handlers are not affected.

A run stops starting work after about 200 seconds (the outbox gets at most 100 of them); a job that stopped there (`partial`) runs again on the next call. Two runs never work on the same job: the second one reports it `skipped`, or leaves it out when it is no longer due.

```powershell
npm run ops -- jobs show                    # each job: enabled, due, last outcome; outbox counts
npm run ops -- jobs run                     # run what is due
npm run ops -- jobs run --job retention --force
npm run ops -- jobs disable retention       # and: jobs enable retention
npm run ops -- outbox retry 1234            # retry one dead event; or: outbox retry --dead
```

Enabling, disabling and retrying are logged in the security log as `jobs`; retention runs as `retention`.

**What calls it.** A scheduled task (Windows Task Scheduler, cron) that runs `npm run ops -- jobs run` from `app/` every 5 minutes, as an account that is a global administrator in MDM. Fabric's own schedules and pipeline Functions activities cannot call the app's Functions (they are refused before the Function runs). The task uses the account's cached Rayfin CLI sign-in; if that expires or conditional access asks for an interactive sign-in, jobs stop until the account signs in again, so check `jobs show` for the last start time. Without a cached sign-in, give it:
- `MDM_FABRIC_API_URL` and `MDM_FABRIC_PUBLISHABLE_KEY`: the app's API URL and publishable key, from `rayfin/.deployments.json`;
- `MDM_ENTRA_TOKEN`: a delegated Entra access token of that account for the scope `https://analysis.windows.net/powerbi/api/Item.Execute.All`.

**Notifications (E7).** The `notify` handler sends change-request events of models with notifications on to the Eventstream in `MDM_NOTIFY_EVENTSTREAM` ([deploy.md](deploy.md) step 9). Approvers who can decide a request hear when it is submitted or revised (global administrators only when nobody else can decide it); the requester hears of the decision; a comment goes to the other side; nobody hears of their own action or of a withdrawal. A grid save, an import or a bulk decision sends one summary per person and one channel post. When the Eventstream refuses or does not answer within 10 seconds, the delivery is retried like any other, so a message may arrive twice but is not lost. Without the secret, events are marked done and nothing is sent.

**When a run fails** the call is rejected with `Jobs failed: <names>`, so the scheduler marks the run failed. `jobs show` prints the error; the log line `[mdm] job <name> failed …` is in the error query above.

## Period end: lock and commit (E12)

To release a model's master data as one official version (month end, a planning cycle), a model administrator:

1. **Locks the model.** On the model page, under "Lock and versions", enter an optional note (for example "November close, back on the 3rd") and choose **Lock**. Every page of the model then shows "Locked by … since …" with the note. Only model administrators can now change members: for everyone else the member form, grid editing, import, change-request submit and approve are disabled, and the server refuses such writes with `locked`. Rejecting a change request stays allowed. Reads, exports and the API's read Functions are unaffected.
2. **Validates all.** On each entity with business rules, run "Validate all" so every member's outcome is current.
3. **Fixes.** Filter the grid by "Has warnings" and fix or retire those members, then validate again. Open change requests wait; approve them before the commit if they belong in this version, or after it.
4. **Commits.** Choose **Commit**, give an optional label, and confirm. If anything is not ready, the dialog lists every reason at once (members with warnings, members not validated, rules changed since the last validate all, a hierarchy that cannot be published) and nothing is written; fix them and commit again. A commit publishes every entity and hierarchy of the model as the next version number, writes `pub.ModelVersion`, and unlocks the model. The model page lists the versions with their label, who and when.

**Unlock** ends a lock without committing. Lock, unlock and commit are in the security log; the outbox carries `model.locked`, `model.unlocked` and `model.committed`. The `releases` retention policy never prunes a release of a model version. Locking does not stop a standalone publish of one entity or hierarchy, design changes or retention.

## Data visibility

- **OneLake mirrors every SQL table**, ignoring MDM roles and masking. Give end users no workspace role; share the app item instead ([deploy.md](deploy.md#data-visibility-in-onelake)).
- **Published releases** leave out sensitive attributes, but keep attributes that a field rule hides from some role. Whoever can read the Lakehouse table sees them. Mark an attribute sensitive if it must stay out of the Lakehouse.
