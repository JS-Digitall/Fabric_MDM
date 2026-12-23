# Deploying Fabric MDM to Fabric

How to put Fabric MDM into a Fabric workspace, check that it works, and repeat this for another environment (B-30). Local development stays as described in [dev-setup.md](dev-setup.md). Setting up a whole new client, including its configuration, roles and retention, is in [new-client.md](new-client.md); running an environment (backups, monitoring, retention) in [operations.md](operations.md).

## Environments

One Fabric workspace per environment (dev, test, prod). Each one has its own app item, SQL database, Lakehouse, secrets and first administrator. Nothing is shared between them. Master data moves between environments only by export and import. The configuration moves with `npm run ops -- config export` and `config import` (B-31, see [new-client.md](new-client.md#4-load-the-configuration)).

| Environment | Workspace | App item | App URL |
|---|---|---|---|
| dev (demo tenant `8eb1873b-…`) | Fabric Apps `ca0903ad-f7e3-4c44-8efa-634aab116e5d` | `fabric-mdm` `295f581d-d8c2-42d2-bf92-119a530a3d55` | <https://upper-north-5f49b21c21-westeurope.webapp.fabricapps.net> |

`rayfin/.deployments.json` (git-ignored, per developer) records every workspace you have deployed to. `npx rayfin up list` shows them. `npx rayfin up switch <workspace>` selects the active one, and `rayfin secret` and the Fabric test suite use it.

## Before the first deploy

- A Fabric workspace on a capacity. **F2 is too small.** On F2 the secrets endpoint took more than 10 seconds, the Functions host timed out reading secrets and every call failed. Dev runs on a larger capacity.
- The Rayfin CLI signed in to the workspace's tenant with the account that will own the app (`npx rayfin login status`). That account becomes the app's identity; see [Who the app runs as](#who-the-app-runs-as).
- `app/packages/functions/host.json`. The template git-ignores it, so a fresh clone has none and `rayfin up` fails without it. Create it with:
  ```json
  {
    "version": "2.0",
    "logging": {
      "applicationInsights": { "samplingSettings": { "isEnabled": true, "excludedTypes": "Request" } },
      "logLevel": { "default": "Information" }
    },
    "extensionBundle": { "id": "Microsoft.Azure.Functions.ExtensionBundle.Preview", "version": "[4.49.0, 5.0.0)" },
    "watchDirectories": ["dist"]
  }
  ```

## Deploy an environment

All commands run from `app/`.

1. **Create the Fabric items.** This is safe to rerun. It creates or finds the SQL database `mdm` and the Lakehouse `mdm_publication`, and never deletes or overwrites anything.
   ```powershell
   npm run fabric:setup -- --workspace-id <workspace GUID>
   ```
   It prints `MDM_SQL_SERVER=…` and `MDM_SQL_DATABASE=…`. You need both values in step 3.
2. **Deploy the app.** Do a dry run first.
   ```powershell
   npx rayfin up --workspace-id <workspace GUID> --item-name fabric-mdm --dry-run
   npx rayfin up --workspace-id <workspace GUID> --item-name fabric-mdm
   ```
   This takes 3 to 5 minutes. It prints the portal link and the app URL. Never add `--force` or `--allow-takeover` without the product owner's agreement: they can drop data or take over another user's app identity.
3. **Set the secrets** of the active deployment. Each command reads its value from stdin:
   ```powershell
   'server FQDN from step 1' | npx rayfin secret set MDM_SQL_SERVER --stdin
   'database name from step 1' | npx rayfin secret set MDM_SQL_DATABASE --stdin
   'first.admin@contoso.com' | npx rayfin secret set MDM_BOOTSTRAP_ADMIN --stdin
   ```
   The secret names are committed in `rayfin/rayfin.yml` and `secrets.generated.ts`. The values live only in Fabric.
4. **Deploy again** (step 2) so the Functions pick up the secrets.
5. **Open the app** at its URL and sign in as the bootstrap admin. On the first call the app migrates the database itself and makes `MDM_BOOTSTRAP_ADMIN` an administrator. That happens once, on a fresh database; the app records it, so later changes to the setting do nothing, and an administrator who revokes every grant is not re-granted. To recover, an existing administrator grants the role on the Security screen. If `MDM_BOOTSTRAP_ADMIN` had a typo, or the only administrator cannot sign in, the app cannot repair it: you need a fresh database, or direct SQL access as the database owner to fix the grant.
6. **Expose publication in the Lakehouse.** This adds the schema shortcut `mdm_publication/Tables/mdm_pub` → `mdm/Tables/pub`. Fabric mirrors the SQL database's `pub` schema to OneLake, and through this shortcut every published table appears in the Lakehouse as `mdm_pub.<model>_<entity>`. Safe to rerun: an existing shortcut is left alone, and other shortcuts are kept.
   ```powershell
   npm run fabric:setup -- --workspace-id <workspace GUID> --shortcut
   ```
   It edits the Lakehouse definition, not the shortcuts API, because the Rayfin CLI sign-in has no OneLake scopes. Run it after the first deploy, so that migration 7 has created the `pub` schema.
7. **Verify** with the Fabric suite (see below). After the first 1.1 deploy, also check the identity binding: sign in to the UI, run `npm run test:fabric` as the same account, then confirm the bootstrap role assignment has exactly one bound `userId` (the browser and the token exchange give the same Rayfin `sub`). If it has two, or none, stop and report.

8. **Schedule the jobs** (1.2). Fabric's own schedules and pipelines cannot call the app's Functions, so a scheduled task on a machine runs them, as an account that is a global administrator in MDM and has a cached Rayfin CLI sign-in (`npx rayfin login`). On Windows:
   ```powershell
   schtasks /Create /TN "Fabric MDM jobs (dev)" /SC MINUTE /MO 5 /TR 'cmd /c "cd /d <checkout>\app && (npm run ops -- jobs run & npm run ops -- alerts check) >> <checkout>\jobs-task.log 2>&1"'
   # schtasks skips runs on battery; allow them, and stop a run that hangs
   Set-ScheduledTask -TaskName "Fabric MDM jobs (dev)" -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10))
   ```
   Then check `npm run ops -- jobs show` after ten minutes: `lastStartedAt` of `outbox` moves with every run. The task runs only while that account is signed in to Windows, uses whatever branch the checkout is on, and stops working when the CLI sign-in needs an interactive login. See [operations.md](operations.md#jobs).

   That is fine for dev. For test and prod, run the task on an always-on host (a VM or build agent, not a laptop) under a dedicated service account whose CLI sign-in does not need interactive renewal. When the jobs stop, the app's home page warns global administrators ("Jobs are not running") once a job has not started for three of its intervals, at least 15 minutes.
9. **Notifications** (1.2, optional). Change requests can notify approvers and requesters by email and post to a Teams channel per model. The app sends each message to an Eventstream; a Fabric Activator rule turns it into an email or a Teams post. Without this step nothing is sent.
   1. In the workspace, create an **Eventstream** `mdm-notify` with a **Custom endpoint** source. On the source's *Event Hub* tab, *SAS Key Authentication*, copy the **connection string–primary key**.
   2. Set the secrets and deploy again (step 2):
      ```powershell
      Get-Clipboard | npx rayfin secret set MDM_NOTIFY_EVENTSTREAM --stdin
      'https://<app URL>' | npx rayfin secret set MDM_APP_URL --stdin
      ```
   3. Add an **Activator** destination to the Eventstream. In Activator, make one rule for people: filter `audience` is `person`; action *Send email*; recipient `to`; subject `subject`; body with `link`. For each model with a Teams channel, one rule: filter `audience` is `channel` and `modelCode` is the model; action *Teams message* to that channel, with `subject` and `link`.
   4. A model administrator switches notifications on for the model on the Security screen (whole model). Models are off until then.

   Each message carries `{ id, audience, to, kind, requestId, modelCode, modelName, entityCode, entityName, memberCode, actor, subject, link, occurredAt }`: names and keys, never attribute values or comment text. Activator limits apply (about 30 messages per rule and recipient per hour, recipients inside the tenant only), which is why bulk actions send one summary per person. Activator delivery has not been tested on a tenant with mail and Teams; check it with one request before you rely on it. Member codes can contain any printable characters and appear in the email and Teams subjects.

To update an environment later, repeat step 2. Migrations run on the next call. Migration v9 builds indexes on every existing entity table at the first cold start after the upgrade, which can take a while on large tables.

Migration v19 (release 2.2) removes the values of attributes that are already sensitive from every published release, for good:
- **Before upgrading, look for hierarchies whose current definition uses a sensitive attribute.** v19 clears the parents in all their releases, also in releases built with an earlier definition. They can't be recovered. If you still need old parents, copy them out first.
- **Time:** entity releases take about as long for one release as for fifty (1,000,000 rows: 0.5 s). Hierarchy releases take longer the more rows they have: 1,000,000 rows of one hierarchy took 29 s. Both were measured on a local SQL Server, not on Fabric. The whole upgrade call has about 230 seconds. If clearing needs more, the upgrade fails and the app does not start. Pruning may not help: it keeps the releases of model versions and each hierarchy's latest release. With many millions of hierarchy rows, the database owner clears the parents in batches in the SQL editor before the upgrade. Repeat this until no row changes; v19 then has little left to do:

  ```sql
  UPDATE TOP (100000) pub.[<model>_<hierarchy>] SET parentLevel = NULL, parentCode = NULL
  WHERE modelCode = N'<model of the entity>' AND entityCode = N'<entity>' AND parentCode IS NOT NULL
  ```

  The same statement helps before marking an attribute sensitive in the app.
- **During the upgrade, do not publish and do not change attributes (not only *Sensitive*) on an instance that still runs the older version:** it does not clear releases. If it happened, untick and tick *Sensitive* again on the new version. Do it right away while nobody publishes, because readers see the attribute in between.
- **An index, statistic, constraint or schema-bound view that someone added to a column of a release table stops the upgrade,** and the app does not start. Drop it, then call again.

## Verify a deployment

```powershell
npx rayfin up switch <workspace>   # if more than one deployment exists
npm run test:fabric
```

The suite signs in as the CLI's cached account through the Entra token exchange, the same way an outside system does ([api.md](api.md)). It creates its own model `F<timestamp>` and walks every Function family:
- catalog and every data type;
- members, concurrency and history;
- query paging and batch update;
- approval, rollback and import;
- duplicates, grants and the security log;
- publication: it publishes release 1 of the test entity, then waits up to 10 minutes for `mdm_pub.<model>_Item` to appear in the Lakehouse SQL endpoint. Mirroring usually takes about a minute;
- operations: a retention dry run, and a configuration export whose dry-run import plans nothing.

It never resets the database. Models can't be deleted, so each run leaves its test model behind. Use a dev environment for it, not prod. The account needs to be an administrator in that environment.

Last verified 2026-12-15 (release 1.3): 18 of 18 green on dev, including widening an attribute of a published entity (the release table stays in the Lakehouse; Fabric reseeds a mirrored table after `ALTER COLUMN`). The local unit and integration suites (on SQL Server) cover the full role matrix. That needs several users with passwords, so it can't run on Fabric with a single Entra account.

## Who the app runs as

The deployed Functions connect to the SQL database as **the owner of the app item**, the account that ran the first `rayfin up`. That account is `db_owner` through Fabric, but it has no user (database principal) inside the database. As a result:
- Entity schemas are created with owner `dbo`. Locally they are owned by the app user.
- The least-privilege grants of phase 2 (`db:migrate --app-user`) do not apply on Fabric. MDM security is enforced in the Functions, as everywhere.
- Every row's technical owner is that account. Deploy prod with a dedicated service account rather than a person's account; see [operations.md](operations.md#identity), which also covers what to do when the owner leaves.

## Seeing errors

Refusals, such as approving your own change request, are thrown as `UserThrownError`, so Fabric passes their message through and the UI shows it ("You don't have permission: …"). Validation failures are returned as results, not thrown, and show normally.

Fabric hides the message of any other error thrown inside a Function. The caller gets a generic `500 InternalError: An internal execution error occured during function execution`, and the UI says "Something went wrong on the server".

The real message is in the app's telemetry, which is enabled in `rayfin.yml`. Keep it enabled: turning it off deletes the telemetry resource. Query it about 2 to 3 minutes after the call (more queries in [operations.md](operations.md#observability-b-28)):

```powershell
npx rayfin telemetry query "traces | where severityLevel >= 3 | project timestamp, operation_Name, message | order by timestamp desc | take 20" --timespan PT1H --json
```

The `error_message` inside `message` is the real error.

## Data visibility in OneLake

Fabric SQL databases mirror **every table** to OneLake. The mirror ignores SQL permissions, MDM roles and masking. Anyone with read access to the SQL database item or the workspace can read every column of every entity table there, **including sensitive attributes**.

So give end users **no role on the workspace**. Share the app item with them instead (Execute permission). Workspace roles are for the people who run the environment.
