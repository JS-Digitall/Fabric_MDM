// Change requests (phase 3b): who may see and decide a request, and the SQL for the request tables.
import sql from 'mssql';
import type { ChangeKind, ChangeRequestComment, ChangeRequestSummary, ChangeState, ProposedChange } from '@rayfin-app/shared';
import type { CallerRoles } from '../db.js';
import { inScope, scopeFor } from './authz.js';
import type { EntityMeta } from './catalog.js';
import { emitForRequest } from './outbox.js';

type Meta = Pick<EntityMeta, 'modelCode' | 'code' | 'scopeAttrs'>;
type Channel = ChangeRequestSummary['channel'];
/** The parts of a request visibility depends on; `currentScope` is null only for creates. */
export interface RequestScope extends Requester { scope: (string | null)[]; currentScope: (string | null)[] | null }
/** Who made a request: the email for display, the user id when the request was made on 1.1 or later. */
export interface Requester { requestedBy: string; requestedById: string | null }

/** The request is the caller's: by user id when stored, else (pre-1.1 rows) by email. SQL twin: mineSql. */
export function isRequester(caller: { email: string; userId: string }, req: Requester): boolean {
  return req.requestedById !== null ? req.requestedById === caller.userId : req.requestedBy === caller.email;
}

/** isRequester as a SQL predicate on mdm.ChangeRequest columns; `id` and `email` are bound parameter names. Never UNKNOWN, so NOT works. */
export const mineSql = (id: string, email: string, alias = ''): string =>
  `((${alias}requestedById IS NOT NULL AND ${alias}requestedById = ${id}) OR (${alias}requestedById IS NULL AND ${alias}requestedBy = ${email}))`;

/** Not the requester, and the approve scope covers both where the member is and where it would go. */
export function canDecide(caller: CallerRoles, meta: Meta, req: RequestScope): boolean {
  if (isRequester(caller, req)) return false;
  const s = scopeFor(caller, meta.modelCode, meta.code, 'approve', meta.scopeAttrs);
  return s !== null && inScope(s, req.scope) && (req.currentScope === null || inScope(s, req.currentScope));
}

export function canSeeRequest(caller: CallerRoles, meta: Meta, req: RequestScope): boolean {
  return isRequester(caller, req) || canDecide(caller, meta, req);
}

export type Scope = (string | null)[];
/** A request row as stored; `proposed` is the JSON text. */
export interface RequestRow {
  id: string; modelCode: string; entityCode: string; memberCode: string; kind: ChangeKind; state: ChangeState; revision: number;
  baseVersion: number | null; proposed: string; requestedBy: string; requestedById: string | null; requestedAt: Date; updatedAt: Date;
  decidedBy: string | null; decidedAt: Date | null; channel: Channel; batchId: string | null; restoredFrom: number | null;
  scope1: string | null; scope2: string | null; scope3: string | null;
  currentScope1: string | null; currentScope2: string | null; currentScope3: string | null;
}
/** What a submit or an edit stores: the checked proposal and both row scopes (`currentScope` null for create). */
export interface Proposal {
  kind: ChangeKind; code: string; proposed: ProposedChange; baseVersion: number | null; scope: Scope; currentScope: Scope | null;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const requestScope = (r: RequestRow): RequestScope => ({
  requestedBy: r.requestedBy, requestedById: r.requestedById, scope: [r.scope1, r.scope2, r.scope3],
  currentScope: r.kind === 'create' ? null : [r.currentScope1, r.currentScope2, r.currentScope3],
});

/** The request, or null for a missing or malformed id; `lock` holds it for the rest of the transaction. */
export async function loadRequest(db: { request(): sql.Request }, id: unknown, lock: boolean): Promise<RequestRow | null> {
  if (typeof id !== 'string' || !GUID.test(id)) return null;
  const r = await db.request().input('id', sql.UniqueIdentifier, id)
    .query<RequestRow>(`SELECT * FROM mdm.ChangeRequest${lock ? ' WITH (UPDLOCK, HOLDLOCK)' : ''} WHERE id = @id`);
  return r.recordset[0] ?? null;
}

/** `liveVersion` is the member's current version (null when it doesn't exist yet). */
export function toSummary(r: RequestRow, liveVersion: number | null): ChangeRequestSummary {
  const iso = (d: Date | null) => (d === null ? null : d.toISOString());
  return {
    id: String(r.id), modelCode: r.modelCode, entityCode: r.entityCode, code: r.memberCode, kind: r.kind, state: r.state, revision: r.revision,
    requestedBy: r.requestedBy, requestedAt: r.requestedAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    decidedBy: r.decidedBy, decidedAt: iso(r.decidedAt), channel: r.channel, batchId: r.batchId === null ? null : String(r.batchId),
    restoredFrom: r.restoredFrom,
    // Only an open request can be stale; a decided one is history.
    stale: r.state === 'pending' && r.baseVersion !== null && r.baseVersion !== liveVersion,
  };
}

function bindProposal(rq: sql.Request, p: Proposal): sql.Request {
  rq.input('p', sql.NVarChar(sql.MAX), JSON.stringify(p.proposed)).input('bv', sql.Int, p.baseVersion);
  [0, 1, 2].forEach((i) => rq.input(`s${i + 1}`, sql.NVarChar(100), p.scope[i] ?? null).input(`c${i + 1}`, sql.NVarChar(100), p.currentScope?.[i] ?? null));
  return rq;
}

/** Inserts a pending request. A second open request for the member fails on UX_ChangeRequest_open (SQL error 2601). */
export async function insertRequest(
  tx: sql.Transaction, meta: Meta, p: Proposal, by: { email: string; userId: string }, channel: Channel, batchId: string | null, restoredFrom: number | null = null,
): Promise<RequestRow> {
  const r = await bindProposal(tx.request(), p)
    .input('m', sql.NVarChar(64), meta.modelCode).input('e', sql.NVarChar(64), meta.code).input('code', sql.NVarChar(100), p.code)
    .input('k', sql.NVarChar(10), p.kind).input('by', sql.NVarChar(254), by.email).input('byId', sql.NVarChar(128), by.userId).input('ch', sql.NVarChar(10), channel)
    .input('b', sql.UniqueIdentifier, batchId).input('rf', sql.Int, restoredFrom)
    .query<RequestRow>(`INSERT INTO mdm.ChangeRequest (modelCode, entityCode, memberCode, kind, proposed, baseVersion,
              scope1, scope2, scope3, currentScope1, currentScope2, currentScope3, requestedBy, requestedById, channel, batchId, restoredFrom)
            OUTPUT INSERTED.* VALUES (@m, @e, @code, @k, @p, @bv, @s1, @s2, @s3, @c1, @c2, @c3, @by, @byId, @ch, @b, @rf)`);
  await emitForRequest(tx, 'request.submitted', String(r.recordset[0].id), by.email, batchId);
  return r.recordset[0];
}

/** Either the requester's edit (new proposal, revision + 1) or a final state (withdrawn, approved, rejected). */
export async function updateRequestRow(
  tx: sql.Transaction, id: string, change: { proposal: Proposal } | { state: ChangeState; decidedBy: string }, by: string, actionId: string | null = null,
): Promise<RequestRow> {
  const rq = tx.request().input('id', sql.UniqueIdentifier, id);
  let set: string;
  if ('proposal' in change) {
    bindProposal(rq, change.proposal);
    // An edited rollback no longer matches the version it restored, so it loses that label (the channel stays).
    set = `proposed = @p, baseVersion = @bv, scope1 = @s1, scope2 = @s2, scope3 = @s3,
      currentScope1 = @c1, currentScope2 = @c2, currentScope3 = @c3, restoredFrom = NULL, revision = revision + 1`;
  } else {
    rq.input('st', sql.NVarChar(10), change.state).input('by', sql.NVarChar(254), change.decidedBy);
    set = 'state = @st, decidedBy = @by, decidedAt = SYSUTCDATETIME()';
  }
  const row = (await rq.query<RequestRow>(`UPDATE mdm.ChangeRequest SET ${set}, updatedAt = SYSUTCDATETIME() OUTPUT INSERTED.* WHERE id = @id`)).recordset[0];
  const kind = 'proposal' in change ? 'request.updated' : change.state === 'withdrawn' ? 'request.withdrawn' : 'request.decided';
  await emitForRequest(tx, kind, id, by, actionId);
  return row;
}

/** Canonical form for comparing a snapshot value with today's: decimals without trailing zeros, dates without a time part. */
export function canonical(dataType: string, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (dataType === 'decimal') return String(v).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  if (dataType === 'date') return String(v).slice(0, 10);
  return v;
}

export async function addComment(tx: sql.Transaction, id: string, author: string, body: string, actionId: string | null = null): Promise<ChangeRequestComment> {
  const r = await tx.request().input('id', sql.UniqueIdentifier, id).input('a', sql.NVarChar(254), author).input('b', sql.NVarChar(4000), body)
    .query<{ id: string; author: string; createdAt: Date; body: string }>(
      `INSERT INTO mdm.ChangeRequestComment (changeRequestId, author, body) OUTPUT INSERTED.id, INSERTED.author, INSERTED.createdAt, INSERTED.body VALUES (@id, @a, @b)`);
  const c = r.recordset[0];
  await emitForRequest(tx, 'request.commented', id, author, actionId);
  return { id: String(c.id), author: c.author, createdAt: c.createdAt.toISOString(), body: c.body };
}
