# E7 Notifications: design

Status: approved by the product owner (2026-12-14). Release 1.2, "Never miss a change". Builds on E5 ([outbox and job runner](2026-12-14-e5-outbox-job-runner-design.md)).

## 1. Intent

Change requests sit unnoticed until someone opens the screen. Approvers should learn within minutes that a request waits for them, and requesters should learn when theirs is decided or commented on: by email to the person, and as a post in a Teams channel per model. Everything stays inside Fabric.

## 2. Goals, non-goals, anti-goals

- **Goals:** email to each recipient and a Teams post per model channel, for new, revised, decided and commented requests; on or off per model; delivery within one job cycle (5 minutes) plus Activator's latency; failures visible in `jobs show`.
- **Non-goals:** per-user preferences or digests; notifications for direct member edits, imports or releases (E4b covers operator alerts); in-app notification centre; guest or external recipients.
- **Anti-goals:** attribute values or comment text in a message (a channel is readable by people without MDM roles); notifying people about their own action; a notification failure blocking or rolling back the change itself; a second sending path outside Fabric.

## 3. Constraints

- Functions can't get a Microsoft Graph token (audiences: Sql, Storage, Fabric, AzureAI, ADO), and Rayfin has no Outlook or Teams connector. The app can't send mail or Teams messages itself.
- Spike S2 (2026-12-14, dev): a Function can make outbound HTTPS calls (200 in 66–85 ms), and a signed POST to an Eventstream custom endpoint returns 201 in about 130 ms; the event arrived in the Eventstream. **Not tested:** the Activator rules (the test tenant has no Teams or mailbox). The Activator docs contradict each other on Teams channel posts ("Channel post" is offered as an action; the limitations page says channels aren't supported).
- Activator limits: 30 messages per rule per recipient per hour, 500 per Activator item per hour; internal recipients only; the Activator bot must be in the channel.
- E5: outbox events carry keys only; handlers get at-least-once delivery with retries and dead-lettering.

## 4. Approaches

| Approach | Trade-off |
|---|---|
| Webhook to a Power Automate flow | Mature, Teams channel posts proven; leaves Fabric, needs Power Automate Premium for the HTTP trigger |
| **Eventstream + Activator (chosen)** | Stays in Fabric, no extra licence, personal Teams messages possible; channel posts unverified, an Eventstream uses capacity continuously, channel routing is configured in Activator not in MDM |
| Activator on a scheduled SQL query | No outbound call; preview, Warehouse only, polling latency, duplicate handling unclear |

The product owner chose the Eventstream + Activator path and per-model channels (2026-12-14). If channel posts turn out unsupported, the channel rule switches to a Teams group chat per model; the app's side doesn't change.

## 5. Design

### 5.1 Flow

`ChangeRequest` write → E5 outbox event → `outbox` job → handler `notify` → one HTTPS POST per message to the Eventstream custom endpoint → Activator rules → email and Teams.

### 5.2 Who hears what

| Event | Recipients (by email) | Channel post |
|---|---|---|
| `request.submitted` | approvers of the request | yes |
| `request.updated` (revised and resubmitted) | approvers of the request | yes |
| `request.decided` | the requester | yes |
| `request.commented` | the requester, if an approver commented; the approvers, if the requester commented | no |
| `request.withdrawn` | nobody | no |

- **Approvers of a request:** everyone who could decide it: a role whose `approve` access covers the request's model, entity and scope (the same `scopeFor` / `inScope` rules as the Functions use), minus the requester, who can never decide their own request (`canDecide`). Global administrators count only when no one else could decide it, so they aren't notified of every request in every model but a model administrator's own request still reaches someone.
- **Never the actor:** the person who did the action is removed from the recipients.
- A model with notifications off produces nothing.

### 5.3 Bulk actions: one summary

A grid save can submit up to 500 requests and a bulk decision can decide up to 500; one message per request would break Activator's limits (30 per rule per recipient per hour, 500 per item per hour) and drop other models' notifications. So a bulk action produces one summary (product owner, 2026-12-14):

- Outbox events get an `actionId` (migration v11): the `batchId` of a bulk submit, and one new id per `decideChangeRequest` / `decideChangeRequests` call for its decided and commented events. Single submits, revisions and stand-alone comments have none.
- An event whose `actionId` is shared by more than one event of the same kind is part of a bulk action. The handler keeps `mdm.NotificationAction (actionId, kind, coveredUpToId)`: the first event it handles sends one summary covering every event of that action and kind present at that moment and records the highest id; later events up to that id send nothing. Events committed after the summary (a slow save overlapping a dispatch) get a second, smaller summary.
- Summary per recipient: "12 change requests waiting in Customer / Account" (approvers) or "12 of your change requests were decided" (requester), linking to the inbox (`#/requests` or `#/requests/mine`). One channel post per bulk submit or bulk decision.
- A comment written as part of a decision (it carries the decision's `actionId`) sends nothing of its own: the decision's message covers it.

### 5.4 Message

One Eventstream event per recipient (`audience: "person"`, `to` set) plus one per notification for the channel (`audience: "channel"`, `to` null):

`{ id, audience, to, kind, requestId, modelCode, modelName, entityCode, entityName, memberCode, actor, subject, link, occurredAt }`

- `subject` is built in the app, e.g. "Change request waiting: Customer C-1042".
- `link` is `<MDM_APP_URL>/#/requests/r/<requestId>`, the existing route of the request detail.
- `id` is `<outbox event id>:<recipient or channel>`; Activator can't de-duplicate, so a retried event may produce a duplicate message (accepted).
- Never attribute values or comment text.

### 5.5 Settings and secrets

- `mdm.NotificationSetting (modelCode PK, enabled bit, changedBy, changedAt)`; a model without a row is off.
- Functions `getNotifications` / `setNotifications {modelCode, enabled}`: administrators of the model; logged in the security log. A toggle per model on the Security screen.
- Secrets `MDM_NOTIFY_EVENTSTREAM` (custom endpoint connection string) and `MDM_APP_URL`. Without the connection string, the handler marks deliveries done and sends nothing, so a fresh environment isn't full of dead events; `jobs show` says notifications are not configured.

### 5.6 Delivery

- Handler `notify` registers in `handlers` (E5). It ignores kinds outside 5.2.
- Each POST has a 10-second timeout. A non-2xx answer or a timeout fails the delivery, and E5's backoff and dead-lettering apply. Messages of one event are sent in sequence; a failure part-way resends the whole event on retry (duplicates accepted).

### 5.7 Setup in Fabric (documented, not automated)

In deploy.md: create the Eventstream with a custom endpoint source, store its connection string as `MDM_NOTIFY_EVENTSTREAM`, add an Activator destination with one email rule (`audience = person`, To = `to`, subject = `subject`, context link) and one Teams rule per model (`audience = channel` and `modelCode = …`), and add the Activator bot to each channel.

### 5.8 Testing

- Unit: recipient resolution (scopes, global-admin fallback after removing the requester, actor removed), message building (no values, subject, link, summary wording).
- Int: the handler against the local database with a fake sender: events per kind, model off, secret missing, sender failure → retry, a 3-row grid save → one summary per approver and one channel post, a bulk decision with a note → one summary to each requester and no comment messages.
- Fabric: with `MDM_NOTIFY_EVENTSTREAM` set, a submitted request in the test model produces deliveries marked done.

## 6. Exit

An approver gets an email and the model's channel gets a post within minutes of a request being submitted on a test tenant with Teams and Exchange; until such a tenant is available, the app side is verified to the Eventstream and the Activator side is documented as unverified.

## 7. Rulings and accepted risks

- The Activator side is unverified (no Teams or mailbox in the test tenant; product owner accepted, 2026-12-14): channel posts, the email rule taking `To` from an event field, and whether `RoleAssignment.userEmail` (the Rayfin sign-in email) is a deliverable mailbox. If channel posts fail, use a group chat per model; if `To` can't come from a field, the email rule moves to a Power Automate custom action fed by the same events.
- Global-administrator fallback is computed after removing the requester (builder check).

## 8. Left to the builder

The exact subject wording; the Security-screen layout of the toggle; whether `getNotifications` returns all models or one.
