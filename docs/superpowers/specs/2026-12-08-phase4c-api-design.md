# Phase 4c: documented API (design)

Requirements: B-24/25 (read/write APIs), B-32 (write-back from outside systems). Last piece of Phase 4 (Data in/out), after 4a (import/export) and 4b (duplicate rules).

## Intent

Downstream systems (ERP, CRM, data pipelines) must read master data and send corrections back without a person re-keying them. The overall design (§5) already settled the shape: the API **is** the Functions' REST endpoints, Entra-secured, with no separate API service. Write-back goes through the same save and change-request Functions as the UI (channel `api`), never straight into tables.

So 4c is not a new server. It makes the existing surface usable and trustworthy for an outside developer:

1. A written API guide a developer can follow without reading our source.
2. Closing the gaps that make outside writes look like UI writes in the audit trail.
3. Tests that keep the guide and the code from drifting apart.

## Goals, non-goals, anti-goals

Goals
- `docs/api.md`: authentication, client setup, call model, every Function by area, the result and error shapes, paging, optimistic concurrency, approval mode, limits, and two worked examples (read sync, write-back).
- Every write an outside system makes is recorded with channel `api` in member history and change requests (B-16, B-32), including batch writes.
- A test fails when a Function is added to the contract but not documented.

Non-goals
- A REST façade, OpenAPI document, or generated clients for other languages. The wire envelope is owned by the Rayfin SDK (see Constraints), so an OpenAPI file would describe something we do not control.
- Outbound push (webhooks, events). B-32 is inbound; downstream reads poll `queryMembers` or the semantic model.
- API keys, app-only (service principal) tokens, or rate limiting beyond what the platform does.
- New read endpoints (for example "changed since"). See Assumptions.

Anti-goals
- Any write path that skips validation, row scope, field access, duplicate checks, or approval mode. The API caller is just another user.
- Documentation that promises behaviour the tests do not cover.

## Constraints

- Functions are invoked at `POST {backend}/functions/{name}/invoke` with `X-Publishable-Key`, `Authorization: Bearer <rayfin token>`, and on Fabric `x-ms-workload-resource-moniker`. The response is an SDK envelope (`status`, `output`, `errors`), and `output` is sometimes double JSON-encoded. The SDK itself marks this as an open To-Do. Raw HTTP is therefore documented as informative and subject to change. The supported client is the Rayfin TypeScript SDK (`@microsoft/rayfin-client` + `@microsoft/rayfin-functions`), which works in Node.js.
- Outside callers sign in with `signInWithEntraToken()` (`@microsoft/rayfin-auth-provider-fabric`). `rayfin.yml` already has `externalEntraExchange: true`. The platform requires a **delegated user** Entra token with the `Item.Execute.All` scope, issued in the item's tenant, and the user needs Execute permission on the Fabric item. App-only service-principal tokens are rejected.
- The invoke timeout is 250 s (platform cap). The batch Functions accept up to 500 rows per call.
- The token exchange cannot run against `rayfin-local`, which uses password sign-in. Integration tests cover the Functions, not the Entra exchange.

## Approaches (picked: A, builder call)

- **A. Document the existing Functions, close the channel gaps, guard against drift.** Small, matches §5 of the overall design, and adds no new attack surface. *Picked.*
- **B. A separate REST façade (HTTP routes with resource URLs plus OpenAPI).** Friendlier to non-JavaScript callers, but contradicts the decided "no separate API service" and duplicates every security check in a second place. Rejected.
- **C. Generate OpenAPI from `MdmFunctionsSchema`.** Looks like B for free, but would describe an envelope the SDK owns and flags as unstable. Rejected for now. Revisit if Rayfin publishes a stable wire contract.

## Design

### Channel gap (the only behaviour change)

Today the single-row writes (`createMember`, `updateMember`, `setMemberStatus`, `submitChangeRequest`) record channel `api` unless the caller says `ui` (or `grid`). The batch writes `updateMembers` and `submitChangeRequests` hard-code `grid`, so a nightly write-back of 300 rows would be logged as grid edits by a person.

Change:
- `updateMembers` and `submitChangeRequests` input gain `channel?: 'grid' | 'api'`.
- Omitted means `api`, the same default as the single-row writes, so an outside caller who knows nothing about channels is recorded honestly. Any other value, including `ui`, also means `api`. Do not reuse `channelOf`, which lets `ui` through.
- The grid UI (`MemberList.tsx`) now sends `channel: 'grid'` explicitly.
- `submitChangeRequest` keeps `ui | api`. `importMembers` keeps `import`. `rollbackMember` keeps `rollback`.

No migration: both tables already allow `api`.

### `docs/api.md`

Audience: a developer at a client integrating a downstream system. Plain language, examples in TypeScript.

1. **What the API is.** The same Functions the app uses, the same rules. Pointer to the README for the domain words (model, entity, member, change request).
2. **Access.**
   - The Entra app registration needs the delegated `Item.Execute.All` scope.
   - Use a dedicated user account for each integration, a "service account" user. App-only tokens do not work.
   - The account needs Execute on the Fabric item plus an MDM role grant (Readonly / Steward / Approver) with row scope, exactly like a person.
   - Sensitive fields need field access.
3. **Connect.** A Node.js snippet: `RayfinClient.create` with `functionsService<MdmFunctionsSchema>()`, `signInWithEntraToken`, and `auth.destroy()`. Where the backend URL and publishable key come from (`rayfin.config.json` of the deployed item). `@rayfin-app/shared` is optional: without it, declare the types you use.
4. **Call model.** Each Function takes one `input` object.
   - Writes return `Result<T>` = `{ ok: true, value } | { ok: false, errors: FieldError[] }`.
   - FieldError codes: required, type, maxLength, reference, conflict, invalid, and the rest from `shared`.
   - A thrown error (forbidden, unknown model) surfaces as a `FunctionsError`.
5. **Reading.** `getCatalog` to discover models, entities and attributes. `queryMembers` paging with `pageSize` + `after` / `nextCursor` (with limits). `getMember`, `getMemberHistory`. Masked fields (`MASKED`).
6. **Writing back.**
   - `expectedVersion` optimistic concurrency, and the `conflict` error.
   - Direct vs approval entities: check `editMode` in the catalog. On approval entities, use `submitChangeRequest(s)` and poll `getChangeRequest` / `listChangeRequests`.
   - Batches: up to 500 rows, per-row results, partial success.
   - Duplicates: `findDuplicates` before create (flagged, never blocked).
   - Channel `api` is recorded automatically.
7. **Function reference.** One table per area (catalog, members, change requests, import, duplicates, security/admin): name, who may call it, what it does. Admin Functions are listed but marked as app-only.
8. **Limits and errors.** 250 s timeout, 500 rows per batch, query page size, and retries after a `conflict`.
9. **Raw HTTP (informative).** The request shape and headers, with a warning that the envelope may change and the SDK is the supported path.
10. **Worked examples.**
    - Nightly read sync: page through `queryMembers`.
    - Write-back: read the version, `updateMembers` with per-row error handling, and a fallback to `submitChangeRequests` for approval entities.

### Tests

- Integration (`members.int` / `change-requests.int` or a new `api.int.test.ts`):
  - `updateMembers` without a channel records history channel `api`.
  - With `channel: 'grid'` it records `grid`.
  - `submitChangeRequests` without a channel creates requests with channel `api`.
- Frontend: the `MemberList` spec asserts that the grid save sends `channel: 'grid'` for both direct and approval saves.
- Contract (`contract.test.ts`): every name in `MDM_FUNCTION_NAMES` appears in `docs/api.md` as `` `name` ``. Doc drift fails CI.

## Left to the builder

- Exact wording and ordering inside `docs/api.md`, within the outline above.
- Whether the new integration tests extend existing files or go in `api.int.test.ts`.
- The `queryMembers` page-size limits and other numbers quoted in the guide must be read from code, not guessed.

## Assumptions to confirm (product owner not available, 2026-12-08)

1. **TypeScript SDK is the supported client.** Other languages use raw HTTP at their own risk until Rayfin stabilises the envelope.
2. **Integrations use a dedicated user account** (delegated token), not a service principal. This is a platform limit. That account counts as a licensed Fabric user.
3. **Omitted channel on batch writes means `api`.** This changes the default from `grid`; the grid UI now opts in explicitly.
4. **No separate "changed since" endpoint.** `queryMembers` already filters and sorts on the system field `modifiedAt`, so incremental sync keeps a watermark (pinned by `api.int.test.ts`). Hard deletes do not exist; retirements show up as changes.
5. **No outbound notifications.** Webhooks and events are out of scope.
6. **The Entra exchange is verified only on a deployed item.** Local tests use password sign-in.
