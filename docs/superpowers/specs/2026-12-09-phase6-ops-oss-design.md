# Phase 6: Operations and OSS readiness (design)

Requirements: B-18 (retention), B-27 (availability, backup, recovery), B-28 (observability), B-31 (configuration sync between environments), plus docs, licence and sample config. This is phase 6 of the roadmap in the [overall design](2026-12-06-fabric-mdm-design.md) §8. **Exit criterion:** a second "client" can be configured from the docs alone.

Status: written in autopilot because the product owner was not present. Calls marked *(builder call)* are the agent's and can be corrected. The licence was decided by the coordinator on the product owner's behalf and is provisional (see Assumptions).

## Intent

Phases 0–5 built an MDM app that runs on Fabric. Phase 6 makes it something another team can run and adopt:

1. **Operate it.** Old history and logs can be trimmed on a policy (B-18). There is a written answer to "what if the database is lost?" (B-27). There is a written answer to "what went wrong?" (B-28). On Fabric, a refusal such as "you can't approve your own change" reaches the user as that sentence, not as a generic error.
2. **Promote it.** A model designed in dev reaches test and prod without being retyped (B-31).
3. **Adopt it.** A licence, contribution notes, a sample model, and one guide take a new client from an empty Fabric workspace to a working MDM app.

## Goals, non-goals, anti-goals

Goals
- Refusals reach the caller with their real message on Fabric, as they already do locally.
- A per-category retention policy and a run that reports what it would delete (dry run) before deleting.
- Export of the full configuration as one JSON package keyed by codes. Import into another environment with a preview first, then apply. Reference data can be included.
- Ops docs: service account and item ownership, backup and restore with RPO/RTO, observability (where logs are, sample queries, correlation), retention schedule.
- Docs that walk a new client from zero: `docs/new-client.md` and a sample configuration package.
- Root `LICENSE` (MIT), `CONTRIBUTING.md`, `SECURITY.md`. README and PRODUCT show phase 6 done.

Non-goals
- A scheduler inside the app. Rayfin has none, so retention runs from the ops CLI, either by hand or from any scheduler the client already has.
- Admin screens for retention and sync. The overall design §5.6 sketched them; the CLI is enough for an ops task and keeps the UI unchanged *(builder call)*.
- Two-way sync and deletes during promotion. Promotion is one-way and additive.
- Syncing people: role grants and owners stay per environment.
- Application Insights alert rules. The telemetry resource is allocated by Rayfin and not reachable with our sign-in (see Findings).

Anti-goals
- Retention that deletes current data. A member's latest version, pending change requests, and anything still referenced are never deleted.
- A promotion that silently changes the meaning of existing data. It never changes an attribute's type, length, precision, scale, reference target, mandatory flag or default; differences are reported as conflicts.
- A second write path for configuration. Import calls the same Functions an administrator uses, so validation, authorization and the security log stay in one place.
- Destructive actions in the Fabric workspace without the product owner's yes.

## Constraints (verified 2026-12-09)

| Constraint | Source | Consequence |
|---|---|---|
| Fabric masks every thrown Function error as `InternalError`, *except* `UserDataFunctionError` subclasses. A `UserThrownError` keeps its message (local: HTTP 422; Fabric: status in `x-fabric-udf-status`) | `@microsoft/fabric-user-data-functions` `ensureFormattedReturnType.js` | Caller errors (forbidden, unknown entity, invalid input) throw `UserThrownError`. Programming and SQL errors stay masked |
| The functions client turns `errors[0]` into `Function invocation failed: <string or JSON>` | `@microsoft/rayfin-functions` `FunctionClient.js` | The frontend pulls the readable message out of that wrapper in one place (`mdm()`) |
| No scheduler in Rayfin. Fabric pipelines can't call app Functions with the app's auth | overall design §6 (B-18) | Retention runs from the ops CLI, with a dry run first |
| Fabric SQL DB: automatic full (weekly), differential (12 h) and log (~10 min) backups. PITR 7 days by default, up to 35. A restore creates a **new** database | Learn *Automatic backups in SQL database* | RPO ≈ 10 minutes, without our code. The restore runbook repoints `MDM_SQL_DATABASE` and the Lakehouse shortcut |
| The deployed app identity is the app item's owner (db_owner, no database principal) | phase 5 findings | Ops docs: deploy prod with a dedicated service account so a person leaving doesn't break the app |
| The CLI's Entra token signs in to any deployed app (`signInWithEntraToken`) | phase 5 Fabric suite | An ops CLI can act on dev, test and prod as the signed-in administrator |
| `getCatalog` shows a global administrator every model, entity, attribute, duplicate rule and owner. `getFieldAccess` gives field rules. `queryMembers` pages up to 500 rows | code | Export needs no new read Function |
| No update Function exists for model/entity names, attribute types or mandatory flags | code | Those differences are reported, not applied |

## Approaches

### Refusals on Fabric: picked A *(builder call)*

| | A. Throw `UserThrownError` for caller errors **(picked)** | B. Return `Result` errors instead of throwing |
|---|---|---|
| Change | One helper `refuse(message)`; replace `throw new Error(...)` at caller-error sites | Change every Function's output type and every caller |
| Contract | Unchanged: refusals still reject | Breaking for API clients (docs/api.md) |

### Configuration promotion (B-31): picked A *(builder call)*

| | A. Ops CLI: export via read Functions, import as a plan of ordinary Function calls **(picked)** | B. New server Functions `exportConfiguration` / `importConfiguration` | C. Copy the SQL tables |
|---|---|---|---|
| Write path | The existing admin Functions (validated, authorized, logged) | A second implementation of create/alter in SQL | Bypasses everything; ids differ per environment |
| Atomic | No. Each step is idempotent, so re-running after a failure continues | Could be one transaction, but entity tables are DDL | — |
| Testable | Planner: pure unit tests. Runner: integration tests against rayfin-local | Integration | — |
| UI | None needed; a UI can reuse the planner later | Needs a UI or CLI anyway | — |

C breaks the code-keyed identity rule (§5.3 of the overall design). B duplicates the hardest code in the project. A keeps one write path and makes the import preview a plain list of the calls it will make.

### Retention (B-18): picked A *(builder call)*

| | A. Policy table + `applyRetention` Function, run from the CLI **(picked)** | B. SQL Agent / elastic job | C. Fabric notebook deleting rows |
|---|---|---|---|
| Available | Everywhere the app runs | Not in Fabric SQL DB | Needs SQL rights the CLI doesn't have; second code path |
| Safety rules | In one tested place | Duplicated | Duplicated |

## Design

Three sub-phases, each committed on its own.

### 6a: refusals, retention, ops docs

**Refusals.**
- New `functions/src/mdm/refuse.ts`: `refuse(message) => new UserThrownError(message)`.
- Used at every caller-error throw. That covers authz (`Forbidden: …`), unknown model or entity, invalid input (bad cursor, unknown field or operator, too many `in` values, invalid identifier, invalid dimension or view), and the publication name length.
- Internal errors (SQL failures, missing secrets, lock timeouts) keep `new Error`, so Fabric still hides their details from callers.
- Frontend `mdm()` rethrows a function error as `Error(<readable message>)`. A pure `functionErrorMessage(e)` unwraps `Function invocation failed: {"message":…}`, and `Forbidden: ` becomes "You don't have permission: …" *(builder call: keep the server text after the prefix)*.
- The Fabric suite's self-approval check asserts `/forbidden/i` instead of any rejection.

**Retention data** (migration 8):
- `mdm.RetentionPolicy (category nvarchar(20) PK CHECK IN ('history','changeRequests','securityLog'), keepDays int NOT NULL CHECK (keepDays BETWEEN 30 AND 36500), updatedBy nvarchar(254) NOT NULL, updatedAt datetime2(3) NOT NULL)`. A missing row means keep forever (the default).
- `mdm.SecurityLog.action` also allows `'retention'`. The inline CHECK constraint is looked up and replaced, as in migration 4.
- The security log stays append-only for the app login. Retention deletes from it only through the dbo-owned procedure `mdm.PurgeSecurityLog @cutoff, @batch` (ownership chaining; the app gets `EXECUTE` on it). The procedure reads the stored policy and never deletes anything younger than it allows, whatever cutoff it is given *(builder call: replaces the earlier plan to grant `DELETE`, which would have broken the append-only guarantee the privilege tests pin)*. Indexes on `MemberHistory.changedAt` and `SecurityLog.at` keep the runs cheap. On Fabric the app is db_owner anyway.

**Categories** (what "audit records, versions, imports and attachments" maps to):

| Category | Deletes | Never deletes |
|---|---|---|
| `history` | `mdm.MemberHistory` versions with `changedAt` before the cutoff. This includes import versions (channel `import`) | A member's latest version |
| `changeRequests` | Approved, rejected or withdrawn requests with `updatedAt` before the cutoff, plus their comments. This includes import batches | Pending requests, and requests a remaining history version refers to (`approvedBy` comes from there) |
| `securityLog` | `mdm.SecurityLog` entries with `at` before the cutoff | — |

Attachments don't exist in the product, so there is no category for them. Releases (`pub.*`) are snapshots for downstream analytics and stay outside retention; Lakehouse owners manage them *(builder call)*.

**Functions** (global administrators only; others get `Forbidden`):
- `getRetention({}) → RetentionPolicy[]`: `{ category, keepDays, updatedBy, updatedAt }`.
- `setRetention({ category, keepDays }) → Result<RetentionPolicy | null>`. `keepDays: null` removes the policy (keep forever). Values outside 30..36500 are `invalid`. Every change goes to the security log (`retention`).
- `applyRetention({ dryRun }) → Result<RetentionRun>`. `RetentionRun = { dryRun, complete, categories: { category, keepDays, cutoff, count }[] }`, where `count` is "would delete" or "deleted".
  - Deletes in batches of 5,000 and stops after about 200 s with `complete: false`, so it stays inside the 240 s Function limit. Run it again to continue.
  - A real run writes one `retention` entry to the security log with the counts.
  - The cutoff is computed once, in SQL (`SYSUTCDATETIME()`), per run.

**Ops docs** (`docs/operations.md`, new):
- **Identity.** Who the app runs as, and why prod should be deployed by a dedicated service account. What to do when the owner leaves: take over the item, which needs a yes because `--allow-takeover` changes the identity.
- **Backup and restore (B-27).**
  - Platform backups and PITR, with RPO about 10 min and RTO "restore time + 15 min to repoint" (estimate).
  - Raising retention to 35 days.
  - A restore runbook: restore to a new DB, `rayfin secret set MDM_SQL_DATABASE`, rerun `fabric:setup --shortcut` against the new DB, then run the verification suite.
  - Export-based backup: the configuration package plus member CSV export.
  - Availability is the Fabric capacity's.
- **Observability (B-28).**
  - Where each signal lives: Function traces in the app's telemetry (`rayfin telemetry query`), member history, the security log, change requests and batches, and releases.
  - Correlating them: the client's `invocationId`, the `batchId` of imports and batches, change request ids, and release numbers.
  - Sample queries (errors in the last hour, slow functions).
  - Alerts: not available through our sign-in; recorded.
- **Retention.** Setting a policy, the dry run, the real run, and scheduling it.

### 6b: configuration promotion (B-31)

**Package format** (`format: "fabric-mdm-config"`, `version: 1`), keyed only by codes:

```json
{
  "format": "fabric-mdm-config", "version": 1, "exportedAt": "2026-12-09T12:00:00Z",
  "models": [{
    "code": "CRM", "name": "Customers", "description": null,
    "entities": [{
      "code": "Country", "name": "Country", "description": null, "isReference": true,
      "editMode": "direct", "scopeAttrs": [null, null, null],
      "attributes": [{ "code": "iso2", "name": "ISO code", "dataType": "text", "length": 2, "precision": null, "scale": null,
                       "mandatory": true, "defaultValue": null, "displayOrder": 1, "displayWidth": null, "description": null,
                       "reference": null, "isSensitive": false }],
      "fieldAccess": [{ "attributeCode": "iso2", "role": "requestor", "access": "read" }],
      "duplicateRules": [{ "name": "Same ISO", "fields": [{ "field": "iso2", "method": "exact" }] }],
      "members": [{ "code": "DE", "name": "Germany", "values": { "iso2": "DE" } }]
    }]
  }]
}
```

- `fieldAccess` holds only rules that differ from the defaults.
- `members` appear only on reference entities, and only with `--with-reference-data`.
- Owners and grants are left out.

**Planner** (`packages/ops/src/config.ts`, pure). `planImport(pkg, targetCatalog, targetRules, options) → { steps, conflicts, notes }`. Each step is `{ fn, input, why }`, an ordinary Function call. The order is:
1. `createModel` for missing models.
2. `createEntity` for missing entities, across all models, so reference targets exist.
3. `addAttribute` for missing attributes, in `displayOrder`.
4. `updateAttribute` when the name, description, display order, width or sensitive flag differs.
5. `setScopeAttrs`, then `setEditMode`, when they differ.
6. `setFieldAccess` so the entity's rules equal the package's. A rule in the target but not the package goes back to the default (`access: null`).
7. `saveDuplicateRule` for a missing rule (create) or a rule with the same name and different fields (replace, by `id`). Extra rules in the target are kept.
8. With reference data: `importMembers`. It is previewed first and versions come from the preview, so it creates or updates by code. Chunks of 500 rows.

**Conflicts** are reported, never applied:
- Model or entity name or description, or `isReference`, differs.
- An attribute's data type, length, precision, scale, reference, mandatory flag or default differs.
- `format` or `version` is unknown (the whole import is refused).

**Notes** are informational: models, entities or attributes in the target that aren't in the package (kept).

**Runner** (`runImport(functions, pkg, { apply })`):
- Without `--apply` it prints the plan and conflicts and stops.
- With it, it runs the steps in order and stops at the first failed step, printing it. Re-running continues, because the plan is recomputed against the new state.
- With conflicts it refuses to apply unless `--allow-conflicts`, which applies the rest and leaves the conflicting items as they are.

**Ops CLI** (`packages/ops`, new workspace, built with tsc):

```
npm run ops -- config export  --out <file> [--with-reference-data] [--deployment <name>]
npm run ops -- config import  --file <file> [--apply] [--allow-conflicts] [--with-reference-data] [--deployment <name>]
npm run ops -- retention show|run [--apply] | retention set <category> <days|off>   [--deployment <name>]
```

- **Target:** `MDM_FABRIC_API_URL` and `MDM_FABRIC_PUBLISHABLE_KEY`, else the named or active entry in `rayfin/.deployments.json`. Sign-in uses the Rayfin CLI's cached Entra token, or `MDM_ENTRA_TOKEN` for schedulers. The Fabric sign-in code moves from the tests to `ops`, and the Fabric suite imports it.
- **Export:** requires a global administrator, because `getCatalog` must see everything.

**Sample** (`samples/customer-model.json`): a small "Customers" model in package format.
- A `Country` reference entity with five countries.
- A `Customer` entity with text, decimal, date, bool and reference attributes, `country` as scope dimension 1, approval mode, one duplicate rule, a sensitive `creditLimit`, and one field rule.
- `docs/new-client.md` imports it.

### 6c: OSS readiness and docs

- `LICENSE` at the root: MIT, "Copyright (c) 2026 JS-Digitall". `app/LICENSE` keeps the Rayfin template's Microsoft MIT notice for template-derived files. README explains the two.
- `CONTRIBUTING.md`: setup links, the test commands, migration rules, the docs/api.md contract test, the spec-and-plan workflow, and commit conventions. `SECURITY.md`: how to report, plus the security model in short.
- `docs/new-client.md`, the exit-criterion guide, from an empty workspace to a working app:
  - prerequisites (capacity, accounts);
  - `fabric:setup`, `rayfin up`, secrets and the first admin;
  - the Lakehouse shortcut;
  - importing the sample or promoting from dev;
  - granting roles;
  - the retention policy;
  - running the verification suite, and what to check by hand.
- Updated docs:
  - `docs/api.md`: new Functions, and how errors now surface.
  - `docs/deploy.md`: points to new-client and operations; "Seeing errors" updated.
  - README: status, roadmap, Known limits, licence.
  - PRODUCT.md: Capabilities and Next.
  - Overall design §6/§8: phase 6 as built.

## Assumptions *(record; product owner to confirm)*

1. **Licence (provisional).** MIT, holder "JS-Digitall", the GitHub repo owner. Decided by the coordinator with the product owner absent. The holder name can change before a public release.
2. **No admin UI for retention and sync.** The ops CLI covers them. Screens can reuse the planner later.
3. **People aren't promoted.** Grants and owners are per environment. Field-access rules (per role) are promoted.
4. **Promotion is additive.** Nothing is deleted or retyped in the target. Field rules are the one thing made equal, because resetting a rule to its default loses no data.
5. **Retention minimum 30 days**, with no policy as the default (keep everything). Releases are outside retention.
6. **The app deletes old security-log entries only through `mdm.PurgeSecurityLog`**, called by `applyRetention`, never younger than the stored policy. Each run is itself logged.
7. **Field-rule-hidden values are published.** Publication leaves out sensitive attributes only. A field hidden from a role by a field rule is still in the Lakehouse table, because Lakehouse readers are governed by workspace roles (documented in operations and new-client). An "exclude from publication" switch can come later.
8. **RTO is an estimate.** It is not measured, because a restore drill on the shared workspace creates a database and needs a yes.

## Left to the builder
- CLI argument parsing and output layout.
- The exact sample model content.
- The wording of the friendly forbidden message.

## Findings (implementation, 2026-12-09)

- **Telemetry.** `rayfin telemetry query` reads the app's Application Insights data with KQL (`traces`, `requests`, `union` and `operation_Id` correlation all work), so the observability docs rely on it. Alert rules still need the resource itself, which the CLI sign-in can't reach.
- **The ops CLI didn't exit.** The Rayfin client keeps sockets open, so Node never exited after a command. Calling `process.exit` straight away tripped a libuv assertion on Windows (exit code -1073740791). The CLI now sets the exit code and exits after 200 ms.
- **`retention set history abc` turned the policy off.** `Number('abc')` is `NaN`, which JSON sends as `null`, which means "keep forever". The CLI now accepts only digits or `off`; the server still enforces 30 to 36500.
- **`rayfin up` regenerates `functions/src/types.ts`**, so the retention Functions appeared there only after the deploy; it is committed with them.
- **Verified on Fabric dev** (2026-12-09), after redeploying the same item: migration 8 applied on the first call; `retention show` and a dry-run `retention run`; `config export --with-reference-data` (8 models) and its dry-run import planned 0 steps with 0 conflicts; a dry-run import of `samples/customer-model.json` planned 15 steps with 0 conflicts. The Fabric suite, now with a retention and a promotion check, ran 15 of 15 green, including the readable `Forbidden` on self-approval. The sample was not applied on the shared dev workspace, because models can't be deleted.
- **Exit criterion.** `docs/new-client.md` takes a new client from an empty workspace to a working app with the sample model, roles, retention and verification, linking deploy.md and operations.md for detail. It was checked by reading against the commands verified above, not by a second person on a fresh workspace.

## Open items carried forward
- **OneLake mirroring of columns added later** to a `pub` table (ALTER TABLE ADD) is unverified on Fabric. Our sign-in can list tables through the SQL endpoint but not their columns.
- **Browser-level accessibility check** (phase 0 carry-over 8) needs a browser runner such as Playwright; not added.
- **Alerts** on Function errors need access to the app's Application Insights resource.
- **Non-interactive scheduling** of retention needs an Entra token for a service account (`MDM_ENTRA_TOKEN`).
- **Production deployment** with a dedicated service account as the item owner (operations.md, Identity) is still to do; dev runs as a person's account.
- **Leftover test models** on Fabric dev: each Fabric suite run leaves an `F…` model, because models can't be deleted.
- **Frontend flake:** the ImportWizard component test can time out under heavy machine load; it passes on rerun.
