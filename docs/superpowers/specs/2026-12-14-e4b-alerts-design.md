# E4b Alerts: design

Status: approved under the release owner's standing instruction (decisions taken autonomously, 2026-12-14).

## 1. Intent

Operators hear within minutes when a Function fails with an internal error, publication included (B-28), instead of finding out from a user. Exit criterion of 1.2: one alert fires end to end.

## 2. Findings

- Telemetry is reachable only through `npx rayfin telemetry query` with the CLI's sign-in. A Function cannot read it (no token audience for Application Insights).
- In telemetry, every failed call writes a trace (severity 3) `Error during function invoke: {"errorCode": ...}`. Refusals (`refuse()`, permission and validation) have `errorCode` `UserThrown`; internal errors have `InternalError` and others. Publication failures are failed `publishEntity` calls.
- The CLI rejects some KQL (`max()` in `summarize`, `!= ''`) as "not a valid KQL query"; the query below was tested on dev.
- The jobs already run from a scheduled task with that sign-in (E5).

## 3. Approaches

1. **The ops CLI queries telemetry and hands the failures to a Function, which deduplicates and sends** (chosen). The Eventstream secret stays in Fabric; the same channel as E7; one place decides who hears.
2. The ops CLI sends to the Eventstream itself. Needs the connection string on the machine; a second sender to maintain.
3. Azure Monitor alert rules on Application Insights. Needs access to the resource, which the Rayfin sign-in does not give (operations.md). Better when that access exists; documented as such.

## 4. Design

- **Query** (ops, `alerts check [--timespan PT1H]`): `traces | where severityLevel >= 3 | where message has 'Error during function invoke' | where message !has 'UserThrown' | project timestamp, operation_Name, operation_Id`, at most 500 rows. Message text is never forwarded: it may hold member values.
- **Function `raiseAlerts({ failures: { ref, functionName, at }[] })`**, global administrators only, at most 500 failures. Returns `{ received, new, notified }`.
  - `mdm.Alert (ref PK, functionName, occurredAt, raisedAt)` (migration v12) remembers each reported `operation_Id`, so overlapping query windows alert once. Rows older than 7 days are deleted on each call.
  - New failures produce one message per global administrator through the E7 Eventstream: `audience` `person`, `kind` `alert.raised`, subject `3 failed calls in Fabric MDM: publishEntity, importMembers`, link the app's URL. Model fields are null.
  - Failures are recorded only after a successful send, so a send that fails is retried by the next check. Without `MDM_NOTIFY_EVENTSTREAM` they are recorded and nothing is sent (`notified: 0`).
- **Schedule:** the scheduled task of deploy.md step 8 runs `alerts check` after `jobs run`.

## 5. Rulings and accepted risks

- Ruling: alerts go to global administrators, not a separate operator list — they are the ones who can act; a list would need its own UI. Cost if wrong: an operator without the role is not told.
- Ruling: no channel post for alerts — the Activator rule for people already handles them. Cost: no Teams post for alerts.
- Ruling: crashes outside a Function call (worker restarts, `operation_Name` empty) are not alerted — they are not tied to a call a user made and often recover. Cost: a crash loop is noticed only through failing calls.
- Accepted risk: the scheduled task stops when the CLI sign-in expires; then no alerts are raised either. `jobs show` shows the last run.
