# Fabric MDM API

A guide for developers who connect another system to Fabric MDM: read master data out, write changes back.

## 1. What the API is

The API is the set of Fabric User Data Functions the app itself calls. There is no separate API service. An outside system calls the same Functions as the app, under the same rules:

- role, entity and row scope;
- field access, including sensitive fields;
- validation;
- approval;
- history.

Anything the API returns, the same person could see in the app. Anything it refuses, the app refuses too.

The README explains the domain words: model, entity, attribute, member, change request (see *Words used in this README* in the [README](../README.md)).

## 2. Access

An integration signs in as a **user**, not as an application.

1. **App registration.** Register an app in Microsoft Entra ID. Give it the delegated Fabric permission `Item.Execute.All`.
2. **Integration account.** Create one user account for each integration, for example `mdm-erp-sync@contoso.com`. The platform accepts only delegated user tokens, issued in the tenant of the Fabric item. App-only (service principal) tokens are rejected.
3. **Fabric permission.** Give the account *Execute* on the Fabric item.
4. **MDM role.** Give the account a role in the app (*Security* screen), with row scope, exactly as you would for a person:
   - `readonly` to read.
   - `steward` to write directly.
   - `requestor` to submit change requests.
   - `approver` to decide change requests.
5. **Sensitive fields.** These stay hidden until the account's role is given field access.

**Why no service principal (E6, checked 2026-12-14).** Fabric Apps does not let a service principal request a Rayfin session yet: the Fabric Apps lifecycle guide lists "Service principal requests a Rayfin or handoff token" and "signs in as an app user" as *not yet available*, and the direct Entra exchange takes only delegated user tokens. Until that changes, an integration runs as its own user account as above. Keep that account out of interactive use: exclude it from MFA prompts only through a conditional-access policy your identity team owns, store its refresh token in the integration's secret store, and give it the narrowest MDM role. When Fabric adds service-principal sign-in, the app needs no change beyond the role assignment: roles are bound to the Rayfin user id on first sign-in.

## 3. Connect

The Rayfin TypeScript SDK is the supported client. It runs in Node.js 20 or later.

```bash
npm install @microsoft/rayfin-client @microsoft/rayfin-functions @microsoft/rayfin-auth @microsoft/rayfin-auth-provider-fabric
```

The backend URL and the publishable key are in the deployed item's `rayfin.config.json` (`apiUrl`, `publishableKey`). The backend URL is the absolute HTTPS workload URL, including the capacity, workspace and item path, for example `https://westeurope.pbidedicated.windows.net/v1/tenants/<tenant>/workspaces/<workspace>/appbackends/<item>/BaaSService/`. `rayfin up` prints it as *Endpoint*.

```ts
import { browserSession } from '@microsoft/rayfin-auth';
import { signInWithEntraToken } from '@microsoft/rayfin-auth-provider-fabric';
import { RayfinClient } from '@microsoft/rayfin-client';
import { functionsService } from '@microsoft/rayfin-functions';
import type { MdmFunctionsSchema } from './mdm-types'; // see below

const client = RayfinClient.create({
  baseUrl: process.env.MDM_BACKEND_URL!,
  publishableKey: process.env.MDM_PUBLISHABLE_KEY!,
  auth: browserSession({ storage: false }), // memory only; works in Node.js
  services: { functions: functionsService<MdmFunctionsSchema>() },
});

// A delegated Entra access token for the integration account,
// with scope https://api.fabric.microsoft.com/Item.Execute.All (for example via MSAL).
await signInWithEntraToken(client.auth, { entraToken });

const catalog = await client.functions.getCatalog.invoke({ input: {} });
// ...
client.auth.destroy(); // stop background token refresh when the job ends
```

The token exchange happens once. After that the SDK refreshes the session itself. Verified on a real Fabric deploy on 2026-12-09: the Fabric test suite signs in exactly this way, with a delegated token of the deploying account.

**Types.** `MdmFunctionsSchema` and the types below are in `app/packages/shared/src/mdm.ts` of this repository. Copy that file, or declare only the Functions you use. The schema maps each Function name to `{ input: { input: ... }; output: ... }`.

## 4. Call model

Every Function takes one argument, `{ input: { ... } }`, and returns a promise.

```ts
const res = await client.functions.updateMember.invoke({ input: { modelCode, entityCode, code, expectedVersion, values } });
```

**Writes return a `Result`.** A Result is never thrown:

```ts
type Result<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };
interface FieldError { field: string | null; code: FieldErrorCode; message: string; template?: string; params?: Record<string, string | number | null> }
```

`field` is the attribute code, `name`, `status`, `code`, or `null` when the error is about the whole member. The `message` is plain English and can be shown to a person. `template` is the same text with `{placeholders}` (for example `At most {MAX_FILES} files per request`) and `params` their values: use the template as the key to show the message in another language. Templates may be reworded between releases, so treat a missing translation as a fallback to `message`.

| Code | Meaning |
|---|---|
| `required` | A mandatory value is missing |
| `type` | The value has the wrong type for the attribute |
| `tooLong` | Text is longer than the attribute allows |
| `precision` | A decimal has too many digits |
| `range` | A number or date is out of range |
| `reference` | A reference points to a member that does not exist or is not active |
| `conflict` | Someone else changed the member since you read it (`expectedVersion` is stale) |
| `transition` | The status change is not allowed (for example any change to a *retired* member) |
| `duplicate` | A member with this code already exists, or is already requested |
| `invalid` | The input is not valid, or you cannot change this member (missing, or out of your row scope) |
| `notSupported` | The operation is not supported for this entity or attribute |
| `forbiddenField` | Your role may not write this field |
| `lastAdmin` | The change would remove the last administrator |
| `approvalRequired` | The entity needs approval: submit a change request instead |
| `pending` | The member already has an open change request |
| `rule` | A business rule refused the change; the message names the rule, or says the failure is on a field you cannot see |
| `locked` | The model is locked: only model administrators change its members, submit, edit or approve change requests until it is unlocked or committed (rejecting is still allowed). `params`: `model`, `by`, `at` |

**Refusals are thrown.** These include no role on the entity, an unknown model or entity, a filter on a field you cannot read, and an invalid identifier. They arrive as a `FunctionsError` from `@microsoft/rayfin-functions`. Catch it and log it. Do not retry these refusals: the same input fails again. Other thrown errors (an unexpected server error, a timeout) may be temporary.

Refusals keep their message on Fabric too: the error's `errorCode` is `UserThrown` and its message says why (for example `Forbidden: ...`). Any other thrown error arrives as a generic `InternalError` without the reason; treat it as possibly temporary, and ask the app's operators for the reason, which is in the app's telemetry ([deploy.md](deploy.md#seeing-errors)). Results (`ok: false`) are not affected and carry their errors as usual.

**Values.**
- Member values are `string | number | boolean | null`.
- Decimals and dates travel as **strings**, so no precision is lost: `"1234.50"`, `"2026-12-08"`.
- References hold the referenced member's `code`.
- A **retired** attribute is gone from `getCatalog`, member reads and history; sending a value for it is an `invalid` error, like any unknown attribute. Drop it from your mapping when `getCatalog` stops listing it.

**Statuses:**
- `draft`
- `active`
- `inactive`
- `blocked`
- `retired`

## 5. Reading

**Discover the shape.** `getCatalog` returns every model and entity the account can see, with each entity's attributes. It also returns what the caller may do on each entity:

| Field | Meaning |
|---|---|
| `editMode` | `direct` or `approval` |
| `canWrite` | The account can write members directly |
| `canSubmit` | The account can submit change requests |
| `canApprove` | The account can decide change requests |
| `filterable` | Per attribute: the attribute can be used in filters and sorts |

Read the catalog at the start of each run, not once at build time, because administrators change the model in the app.

**Page through members** with `queryMembers`:

```ts
{ modelCode, entityCode, search?, filters: Filter[], orderBy: OrderBy[], pageSize, after? }
// → { rows: MemberRow[], nextCursor: string | null, total?: number }
```

- `total` is the number of members that match the search, filters and your scope. It is returned on the first page only (no `after`); later pages omit it.
- `pageSize` is clamped to 1–500.
- Pass the previous `nextCursor` as `after`. It is `null` on the last page.
- Paging is keyset based: the cursor holds the last row's sort values plus `id`. With the default order (`id`) or a sort on a field that does not change during the run, it never skips or repeats a member while other people edit. When you sort on a field that can change (`name`, `modifiedAt`, an attribute), a member edited mid-run can come back on a later page or, if it moves before the cursor, be missed until the next run. Make your downstream upsert idempotent.
- Filter operators: `eq`, `ne`, `lt`, `le`, `gt`, `ge`, `contains`, `startsWith`, `in` (at most 500 values) and `isNull` (`value: false` means "is not null").
- `search` matches the start of `code` or `name`, which uses their indexes. Start it with `*` to match anywhere (`*GmbH`); that reads the whole entity, so it is slower on large ones.
- Besides attributes, you can filter and sort on the system fields `code`, `name`, `status`, `version`, `modifiedBy`, `modifiedAt` and `validationStatus` (`{ field: 'validationStatus', op: 'eq', value: 'warnings' }`).

**A `MemberRow`** has these fields:

| Field | Meaning |
|---|---|
| `id` | The member's id |
| `code` | The member's code |
| `name` | The member's name |
| `status` | The lifecycle status |
| `version` | Starts at 1 and goes up on every change |
| `modifiedBy` | Who last changed the member |
| `modifiedAt` | When the member was last changed |
| `values` | Attribute code → value |
| `masked` | Attribute codes left out of `values` because the account may not read them |
| `pending` | Present when the member has an open change request |
| `validationStatus` | `valid`, `warnings` or `notValidated` (not saved or validated since rules apply) |
| `validationIssues` | The warnings of the last save: `{ ruleId, ruleName, field, template, params }`. An issue on a field you may not read shows as "An issue on a field you can't see" with `field`, `ruleId` and `ruleName` null |

A value that is not in `values` and is listed in `masked` is hidden, not empty.

**Changes since the last run.** Keep the highest `modifiedAt` you have read, the "watermark". Next time, query with `{ field: 'modifiedAt', op: 'ge', value: watermark minus a few minutes }` and order by `modifiedAt`. The overlap catches writes that committed late or share a timestamp, so make your downstream upsert idempotent (compare `version`). Status changes count as changes, so retired members show up too.

Some changes do not touch `modifiedAt`, so the watermark does not see them. Run a full read (no watermark) when:

- the catalog shows a new attribute (adding one with a default fills existing members without changing them);
- the account's role, row scope or field access changed (members or values it could not see before are not "changed").

**One member and its history.**
- `getMember` returns one member by `code`, or `null`.
- `getMemberHistory` returns every version, newest first. Each version records who changed it, when, and through which `channel`: `ui`, `grid`, `import`, `api` or `rollback`.

**Reading a hierarchy.** A derived hierarchy (listed per model under `hierarchies` in `getCatalog`) is a tree over reference attributes: its top nodes are the members of the top level's entity (for a recursive top level, those with an empty recursive attribute), and each node's children are the members below that point to it.

```ts
getHierarchyChildren({ modelCode, hierarchyCode, parent: { level, code } | 'none' | null, pageSize, after? })
// → { nodes: HierarchyNode[], nextCursor: string | null, hasNone: boolean }
readHierarchy({ modelCode, hierarchyCode, pageSize, after? })
// → { rows: HierarchyRow[], nextCursor: string | null }
```

- `parent: null` returns the top nodes. `hasNone` is `true` when the `(none)` node has members; it is not a node itself, so ask for its members with `parent: 'none'`.
- `(none)` holds every member whose parent you cannot see: the reference is empty (at a lower level; at a recursive top level an empty reference makes a top node), points to a retired or missing member or to one outside your row scope, or you may not read the reference attribute (at a recursive top level too, so such a member is never shown as a top node). Such a member keeps its own visible descendants below it. A member of a recursive top level that sits on a loop, below one, or more than 100 levels below a top node or a `(none)` member also goes there directly, once. The hidden parent's code is never returned.
- A `HierarchyNode` is `{ level, modelCode, entityCode, code, name, hasChildren }`; level 0 is the leaf entity. A `HierarchyRow` is the same without `hasChildren` and with `parentLevel` and `parentCode` (both `null` for top nodes and members of `(none)`). `readHierarchy` returns every node once.
- Retired members are left out; every other status appears. Results are ordered by level, top first, then code; `pageSize` is clamped to 1–500 and paging is keyset based (pass `nextCursor` as `after`).
- An unknown hierarchy and one with a level whose entity you cannot read both fail with "Hierarchy not found".

## 6. Writing back

**Optimistic concurrency.** Every update carries `expectedVersion`, the `version` you read. If someone changed the member in the meantime, the write fails with `conflict` ("Someone else changed this member"). Read the member again, re-apply your change, and retry once. If it fails again, report it. Do not overwrite blindly.

**Direct or approval.** Check the entity's `editMode` in the catalog.

- **`direct`.** Write members directly:
  - `createMember` creates a member.
  - `updateMember` changes values and name.
  - `setMemberStatus` changes the lifecycle status.
  - `updateMembers` writes up to 500 rows.
- **`approval`.** A direct write returns `approvalRequired`. Submit instead:
  - `submitChangeRequest` with `kind`: `create`, `update` or `status`.
  - `submitChangeRequests` for up to 500 update rows.

  Then follow the request with `getChangeRequest`, or with `listChangeRequests` (`view: 'mine'`), until its `state` is `approved`, `rejected` or `withdrawn`. A member with an open request refuses another one with `pending`.

**Batches.**
- `updateMembers` and `submitChangeRequests` take at most 500 rows of `{ code, expectedVersion, name?, values? }`.
- Each row is saved on its own. The result has one entry per input row, in input order: `{ code, ok: true, member | request }` or `{ code, ok: false, errors }`.
- A batch can partly succeed. Check every row.
- The outer `Result` is `ok: false` only when the whole batch is refused, for example when it has more than 500 rows.

**Possible duplicates.** Call `findDuplicates` with the new member's `name` and `values` before you create it. It returns `{ matches, truncated }`: the best 20 similar members the account can read, scored by the entity's duplicate rules. Duplicates are flagged, never blocked. Your integration decides whether to create, skip or report.

**Channel.**
- Writes through the API are recorded in history as channel `api`.
- You do not need to pass `channel`. Only the app's own grid sends `channel: 'grid'`, and its forms send `ui`.
- `importMembers` always records `import`.

## 7. Function reference

"Who" is the role the account needs on the entity, within its row scope. Functions marked *app administration* configure the app. They are listed so you recognise them, but integrations should not call them.

### Catalog

| Function | Who | What |
|---|---|---|
| `getCatalog` | Any role | Models, entities, attributes, duplicate rules, and what the caller may do |
| `createModel` | Administrator (*app administration*) | Create a model |
| `createEntity` | Administrator (*app administration*) | Create an entity |
| `addAttribute` | Administrator (*app administration*) | Add an attribute |
| `updateAttribute` | Administrator (*app administration*) | Rename, reorder, describe or mark an attribute sensitive; make it mandatory or optional, widen its length or precision, change its default; `retired: true` hides it, `retired: false` restores it. **Marking it sensitive removes its values from every release for good** and clears the parents in hierarchy releases that use it (see [Publication](#publication)) |
| `setScopeAttrs` | Administrator (*app administration*) | Choose the row-scope attributes; a change is logged as `entity` |
| `setEditMode` | Administrator (*app administration*) | Switch between direct and approval; a change is logged as `entity` |

### Members

| Function | Who | What |
|---|---|---|
| `queryMembers` | Any role | Filter, sort and page members |
| `getMember` | Any role | One member by code |
| `getMemberHistory` | Any role | Every version of a member |
| `createMember` | Steward (direct entities) | Create one member |
| `updateMember` | Steward (direct entities) | Change one member's name and values |
| `updateMembers` | Steward (direct entities) | Change up to 500 members, per-row results |
| `setMemberStatus` | Steward (direct entities) | Change one member's status |

### Change requests

| Function | Who | What |
|---|---|---|
| `submitChangeRequest` | Requestor or steward (approval entities) | Propose a create, update or status change |
| `submitChangeRequests` | Requestor or steward (approval entities) | Propose updates to up to 500 members |
| `updateChangeRequest` | The requester, while pending | Edit your open request (`expectedRevision`) |
| `withdrawChangeRequest` | The requester, while pending | Withdraw your open request |
| `listChangeRequests` | Any role | `view: 'mine'` or `'toDecide'`; `pageSize` up to 200 (default 50); returns `{ rows, nextCursor, total }` |
| `getChangeRequest` | Requester, approvers in scope, administrators | One request with the current and proposed values, and comments |
| `addChangeRequestComment` | Same as `getChangeRequest` | Add a comment |
| `addChangeRequestAttachment` | Same as `getChangeRequest`, while pending | Attach a file: `{ id, fileName, contentType, content }`, `content` in base64. At most 2 MB per file and 5 files per request. `getChangeRequest` lists the files in `attachments` |
| `getChangeRequestAttachment` | Same as `getChangeRequest` | `{ id, attachmentId }` → `{ fileName, contentType, content }` (base64), or null |
| `deleteChangeRequestAttachment` | The person who attached it, while pending | Remove a file |
| `decideChangeRequest` | Approver in scope, not the requester | Approve or reject one request |
| `decideChangeRequests` | Approver in scope, not the requester | Approve or reject several requests, per-item results |
| `rollbackMember` | Steward | Restore an earlier version. This applies directly, or becomes a change request on approval entities: `{ applied }` or `{ request }` |

### Import

| Function | Who | What |
|---|---|---|
| `previewImport` | Steward or requestor | Dry run of up to 500 rows; nothing is written |
| `importMembers` | Steward or requestor | Create and update up to 500 rows (channel `import`); on approval entities this creates change requests |

A row may carry `status` (`draft` or `active`). It applies only when the row creates a member, and only on direct entities; on an existing member it is ignored, and on an approval entity it is a row error.

For a system-to-system sync, prefer `updateMembers` or `submitChangeRequests`. The import Functions serve the app's file import.

### Duplicates

| Function | Who | What |
|---|---|---|
| `findDuplicates` | Any role | Possible duplicates of a new or edited member |
| `saveDuplicateRule` | Administrator (*app administration*) | Create or replace a duplicate rule (at most 10 per entity) |
| `deleteDuplicateRule` | Administrator (*app administration*) | Delete a duplicate rule |

### Business rules

| Function | Who | What |
|---|---|---|
| `listBusinessRules` | Administrator (*app administration*) | The entity's rules, enabled and disabled, by priority then name |
| `saveBusinessRule` | Administrator (*app administration*) | Create (no `id`) or replace a rule: `name`, `description?`, `enabled`, `priority`, `definition` (`when`, `then`, `else`, `severity`, `message?`). An invalid definition returns field errors |
| `deleteBusinessRule` | Administrator (*app administration*) | Delete a rule |
| `validateMembers` | Administrator (*app administration*) | "Validate all": re-runs the enabled rules over every member in code order, 500 per batch, and stores `validationStatus` and `validationIssues` only (no values, history or outbox events). Returns `{ checked, warnings, errors, nextCursor, startedAt }` for the call; it stops before the Function time limit, so call again with `after: nextCursor` and the first call's `startedAt` until `nextCursor` is null. Members breaking an `error` rule are stored as issues with status `warnings`; a `default` or `derive` whose value differs is an issue, never written. One security-log entry (`validate`) per run |

The catalog shows administrators `rulesChangedAt` and `rulesValidatedAt` (start of the last finished validate all); rules changed since the last run when the first is later. Every save and delete marks the entity's rules as changed and writes a security-log entry (`businessRule`). An attribute used by an enabled rule cannot be retired until the rule is disabled or changed. Each member carries `validationStatus` (`valid`, `warnings`, `notValidated`) and `validationIssues`.

Every create and every change of name or values runs the entity's enabled rules, in priority order then by name, on every path: the save Functions, the grid, import, change request submit and approve (approve runs them again on the current member), and rollback. `default` and `derive` set their field even where you may not write it. An `error` rule that fails refuses the save with field errors of code `rule` (`params` name the field and the rule); on a field you may not read the error has `field` null and says "A rule refused this change on a field you can't see". A `warning` rule saves and is stored in `validationIssues`; `previewImport` lists them per row as `warnings`. Status changes do not run rules and keep the stored outcome, so a member breaking a new error rule can still be retired; any other edit of it is refused until it fixes the breach. A rule pattern that needs more than a second to check a value refuses the save with an error of code `rule`, even when the rule only warns; *Validate all* stores it as an issue. A pattern that timed out is not tried again in the same call, and once slow patterns have cost three seconds in one call (checks under 0.01 seconds don't count), no pattern runs any more.

A member whose status changes while validate all is running keeps its earlier validation result until its next save or run.

A `default` rule runs after the mandatory checks, so it cannot satisfy a mandatory attribute on create; give the attribute its own default value for that.

### Hierarchies

| Function | Who | What |
|---|---|---|
| `saveHierarchy` | Administrator of the model (*app administration*) | Create or replace (by `code`) a derived hierarchy: `code` (entity code rules, unique in the model and never an entity's code), `name`, `description?`, `leaf` (an entity of the model) and 1 to 9 `steps` of reference attributes, bottom up; at most one recursive step, as the last. You must read every level's entity. A bad chain returns field errors. Logged as `hierarchy` |
| `deleteHierarchy` | Administrator of the model (*app administration*) | Delete a hierarchy. Logged as `hierarchy` |
| `getHierarchyChildren` | Readers of every level's entity | One page of a node's children, or the top nodes, and whether `(none)` has members (see "Reading a hierarchy" in section 5) |
| `readHierarchy` | Readers of every level's entity | Every node once with its parent, paged |

`getCatalog` lists a model's hierarchies under `hierarchies`, only those whose every level's entity you can read. An attribute a hierarchy uses cannot be retired until the hierarchy is changed or deleted, and a new entity cannot take a hierarchy's code.

### Publication

| Function | Who | What |
|---|---|---|
| `publishEntity` | Administrator (*app administration*) | Append a snapshot of the entity's active members as the next numbered release; optional `note` (at most 500 characters). Returns the release |
| `listReleases` | Any role | The entity's releases, newest first |
| `publishHierarchy` | Administrator of the model (*app administration*) who can read every level's entity (else refused as `Forbidden`, as for save) | Append the active members of a hierarchy as the next numbered release (no caller scope: publication sees every row); optional `note` (at most 500 characters). Refused while a step's attribute is sensitive. Returns the release `{ modelCode, hierarchyCode, number, publishedBy, publishedAt, nodeCount, note, modelVersion }` (`modelVersion` is `null`: a release published on its own) |
| `listHierarchyReleases` | Administrator of the model (*app administration*) | The hierarchy's releases, newest first |

A release is written to the table `pub.<model>_<entity>` in the MDM database, one row per active member, keyed by `releaseNumber` and `code`. Sensitive attributes are left out; reference attributes hold the target's code. An attribute added later is a new column, and older releases hold NULL in it. Marking an attribute sensitive empties its column in every release for good, releases of a model version included, and sets `parentLevel` and `parentCode` to NULL for the entity's rows in releases of hierarchies that use it; the security log entry then carries `releasesBlanked: true`. Turning it off again does not bring old values back: the next release carries them. Marking sensitive and changing a length or precision wait for running publishes and hold back new ones until they finish. On Fabric the Lakehouse reaches the table through a shortcut (see [deploy.md](deploy.md)). Analytics reads it there instead of calling the API.

A hierarchy release goes to `pub.<model>_<hierarchy>`, one row per node as `readHierarchy` returns it (`level`, `modelCode`, `entityCode`, `code`, `name`, `parentLevel`, `parentCode`) plus `releaseNumber` and `publishedAt`, keyed by `releaseNumber`, `level` and `code`. A release holds active members only (`readHierarchy` shows every member that is not retired). The same tree rules apply: an active member below a member that is not active sits under `(none)` with its subtree, and loop members sit under `(none)` with no parent. Two publications that would share a table name (codes may contain `_`) are refused with `conflict`. Each release emits an outbox event `hierarchy.published` (`entityCode` = the leaf entity, `memberCode` = the hierarchy code, `version` = the release number). The `releases` retention policy prunes hierarchy releases like entity releases, always keeping each hierarchy's latest.

**Reading a release.** A table keeps every release, so always pick one. In the Lakehouse the schema is `mdm_pub`; in the MDM database it is `pub`. For entity `Product` of model `Sales`:

```sql
-- The latest release
SELECT * FROM mdm_pub.Sales_Product
WHERE releaseNumber = (SELECT MAX(releaseNumber) FROM mdm_pub.Sales_Product);

-- Model version 3
SELECT p.* FROM mdm_pub.Sales_Product p
JOIN mdm_pub.ModelVersion v ON v.releaseNumber = p.releaseNumber
WHERE v.modelCode = 'Sales' AND v.versionNumber = 3 AND v.kind = 'entity' AND v.code = 'Product';
```

For a hierarchy, use its table, `v.kind = 'hierarchy'` and its code. **A release without active members has no rows:** the first query then returns the release before it. The second returns nothing, which is right. `listReleases` (for hierarchies `listHierarchyReleases`) shows the true latest number.

### Lock

| Function | Who | What |
|---|---|---|
| `lockModel` | Administrator of the model (*app administration*) | `{ modelCode, note? }` (note at most 500 characters): lock the whole model. Returns `{ by, at, note }`. Locking a locked model is refused with `invalid` on `modelCode`. Logged as `lock` |
| `unlockModel` | Administrator of the model (*app administration*) | `{ modelCode }`: unlock without committing. Unlocking an open model is refused with `invalid` on `modelCode`. Logged as `unlock` |
| `commitModel` | Administrator of the model (*app administration*) who can read every level of the model's hierarchies | `{ modelCode, label? }` (label at most 200 characters): in one transaction, publish every entity (empty ones too) and then every hierarchy of the model, in code order, as the next model version, then unlock. Returns `{ number, label, committedBy, committedAt, releases: { kind, code, releaseNumber }[] }`. Logged as `commit` |
| `listModelVersions` | Any role in the model | The model's versions, newest first, in the same shape |

An entity-only administrator is not an administrator of the model. `getCatalog` shows every reader of a model its lock as `lock: { by, at, note }`, or `null` while it is open. Each lock and unlock emits an outbox event `model.locked` or `model.unlocked` (`modelCode`, `actorEmail`); model events carry an empty `entityCode` (`''`) and no `memberCode`.

**Commit.** Nothing is written unless every check passes; all failures come back together, one field error per entity or hierarchy with `field` = its code: the model is not locked (`invalid` on `modelCode`, alone: "Lock the model before committing"); an entity has non-retired members with warnings ("{entity}: {n} members with warnings", any entity); an entity with an enabled business rule and non-retired members has members not validated, or its rules changed since its last "validate all"; a hierarchy has a sensitive step attribute (`invalid`); another object's releases hold the `pub` table name (`conflict`). A publish that fails mid-commit rolls the whole commit back: no releases, no version, the model stays locked. Each release carries `modelVersion` (also in `listReleases` and `listHierarchyReleases`; `null` for a release published on its own) and emits its usual `release.published` or `hierarchy.published` event; the commit then emits `model.committed` with `version` = the version number. Downstream, `pub.ModelVersion` holds one row per release of each version (`modelCode`, `versionNumber`, `label`, `committedBy`, `committedAt`, `kind`, `code`, `releaseNumber`): join it to the `pub.<model>_<object>` tables on `releaseNumber` to read one version. The `releases` retention policy never prunes a release of a model version.

### Security

All of these are *app administration*. A model administrator can change only their own model.

| Function | What |
|---|---|
| `listAccess` | List role grants |
| `grantAccess` | Grant a role |
| `updateAccess` | Change a grant |
| `revokeAccess` | Remove a grant |
| `listScopeValues` | Values of a scope dimension, for choosing a grant's row scope |
| `getFieldAccess` | Field access rules of an entity |
| `setFieldAccess` | Set a role's access to a field |
| `getSecurityLog` | The audit log of security changes |
| `setOwners` | Set the owners of a model or entity |

### Retention

Global administrators only. See [operations.md](operations.md#retention-b-18).

| Function | What |
|---|---|
| `getRetention` | The retention policies, one per category that has one (`history`, `changeRequests`, `securityLog`, `releases`, `outbox`). `outbox` keeps 30 days unless changed |
| `setRetention` | Set `keepDays` (30 to 36500) for a category, or `null` to keep it forever. Logged in the security log |
| `applyRetention` | Delete what the policies allow. `dryRun` (default `true`) only counts. Never deletes a member's latest version, a pending change request, a request a kept version refers to, an entity's or hierarchy's latest release, a release of a model version, or an outbox event that is not done. The `releases` policy covers entity and hierarchy releases alike. Returns per-category counts and `complete: false` when it ran out of time; run it again to continue |

### Jobs

Global administrators only. See [operations.md](operations.md#jobs).

| Function | What |
|---|---|
| `runJobs` | Run the jobs that are due (`outbox` on every run, `retention` once a day). `jobs` names which to consider; `force: true` ignores due times. Returns one outcome per job run: `ok`, `partial` (out of time; the next run continues), `failed` or `skipped` (another run holds it). Rejects with `Jobs failed: …` when a job failed, after recording it |
| `listJobs` | Each job's state (enabled, running, due at, last outcome and result, last run by) and outbox counts by state |
| `setJobEnabled` | Enable or disable a job. Logged in the security log as `jobs` |
| `retryOutbox` | Give either `id` (one event) or `dead: true` (all): moves dead deliveries back to pending. Logged as `jobs` |
| `raiseAlerts` | `{ failures: { ref, functionName, at }[] }`, at most 500, from the app's telemetry (`npm run ops -- alerts check`). Notifies global administrators of failures not reported before; returns `{ received, new, notified }` |

### Notifications

Administrators of the model. Change requests in a model with notifications on are sent by email and to the model's Teams channel through Fabric Activator ([deploy.md](deploy.md)); a model is off until switched on.

| Function | What it does |
|---|---|
| `getNotifications` | `{ modelCode }` → `{ modelCode, enabled, changedBy, changedAt }` |
| `setNotifications` | `{ modelCode, enabled }`. Logged in the security log as `notifications` |

## 8. Limits

| Limit | Value |
|---|---|
| Rows per batch (`updateMembers`, `submitChangeRequests`, `previewImport`, `importMembers`) | 500 |
| `queryMembers` page size | 1–500 |
| Values in an `in` filter | 500 |
| Requests per `decideChangeRequests` | 500 |
| `listChangeRequests` page size | up to 200, default 50 |
| `findDuplicates` matches | best 20 |
| Time per call | 250 seconds |

Retry these:

- `conflict`, after reading the member again;
- a batch row with `invalid` and the message "Could not be saved, try again" (a passing database error);
- `pending`, once the open change request is decided;
- network and timeout errors.

Other row errors, such as `required` or `forbiddenField`, fail the same way every time until the data or the account's access changes.

## 9. Raw HTTP (informative)

The SDK sends each call as follows:

```
POST {apiUrl}/functions/{name}/invoke
X-Publishable-Key: <publishable key>
Authorization: Bearer <Rayfin access token>
x-ms-workload-resource-moniker: <item moniker>   (on Fabric)
Content-Type: application/json

{ "input": { ... } }
```

The response is an SDK envelope with `status`, `output` and `errors`. Today `output` is sometimes JSON-encoded twice. This envelope is not stable, so use the SDK. If you must use another language, treat this section as a description of today's behaviour, not a contract.

## 10. Worked examples

### Nightly read sync

```ts
const fns = client.functions;
let after: string | undefined;
const since = await loadWatermark(); // null on the first run; minus a few minutes of overlap
let watermark = since;
do {
  const page = await fns.queryMembers.invoke({ input: {
    modelCode: 'Vendors', entityCode: 'Supplier',
    filters: since ? [{ field: 'modifiedAt', op: 'ge', value: since }] : [],
    orderBy: [{ field: 'modifiedAt', dir: 'asc' }],
    pageSize: 500, after,
  } });
  for (const m of page.rows) {
    await upsertDownstream(m.code, m.version, m.status, m.values); // idempotent; m.masked: fields this account cannot read
    watermark = m.modifiedAt;
  }
  after = page.nextCursor ?? undefined;
} while (after);
await saveWatermark(watermark);
```

### Write-back

```ts
const ref = { modelCode: 'Vendors', entityCode: 'Supplier' };
const entity = (await fns.getCatalog.invoke({ input: {} }))
  .models.find((m) => m.code === ref.modelCode)!.entities.find((e) => e.code === ref.entityCode)!;

// Read the current versions of the members you want to change.
const current = await fns.queryMembers.invoke({ input: {
  ...ref, filters: [{ field: 'code', op: 'in', value: changes.map((c) => c.code) }], orderBy: [], pageSize: 500,
} });
const version = new Map(current.rows.map((m) => [m.code, m.version]));
const rows = changes.map((c) => ({ code: c.code, expectedVersion: version.get(c.code)!, values: c.values }));

const res = entity.editMode === 'approval'
  ? await fns.submitChangeRequests.invoke({ input: { ...ref, rows } })
  : await fns.updateMembers.invoke({ input: { ...ref, rows } });

if (!res.ok) throw new Error(res.errors.map((e) => e.message).join('; ')); // whole batch refused
for (const row of res.value) {
  if (row.ok) continue;
  if (row.errors.some((e) => e.code === 'conflict' || e.code === 'pending' || e.message === 'Could not be saved, try again')) retryLater(row.code);
  else report(row.code, row.errors);
}
```
