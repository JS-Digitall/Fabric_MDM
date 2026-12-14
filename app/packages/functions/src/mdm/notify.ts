// E7 notifications: who hears about a change-request event, and what the message to the Eventstream says.
// Keys and names only, never attribute values or comment text: a Teams channel is readable by people without MDM roles.
import { createHmac } from 'node:crypto';
import sql from 'mssql';
import type { OutboxKind, Role, ScopeAttrs } from '@rayfin-app/shared';
import type { Assignment } from '../db.js';
import { canDecide, type RequestScope } from './change-requests.js';
import type { OutboxHandler, OutboxRow } from './jobs.js';

export interface NotifyRequest extends RequestScope {
  id: string; modelCode: string; modelName: string; entityCode: string; entityName: string; memberCode: string;
  scopeAttrs: ScopeAttrs; state: string;
}
export interface UserRoles { email: string; userId: string | null; assignments: Assignment[] }

/** Model fields are null only for alerts (`alert.raised`). */
export interface NotifyMessage {
  id: string; audience: 'person' | 'channel'; to: string | null; kind: OutboxKind | 'alert.raised'; requestId: string | null;
  modelCode: string | null; modelName: string | null; entityCode: string | null; entityName: string | null; memberCode: string | null;
  actor: string; subject: string; link: string; occurredAt: string;
}

const lower = (s: string) => s.toLowerCase();
const isGlobal = (a: Assignment) => a.modelCode === null;

/**
 * Everyone who could decide the request (sorted emails). Global administrators count only when nobody else could,
 * so they don't hear of every request in every model, yet a model administrator's own request still reaches someone.
 */
export function deciders(users: UserRoles[], req: NotifyRequest): string[] {
  const meta = { modelCode: req.modelCode, code: req.entityCode, scopeAttrs: req.scopeAttrs };
  const can = (u: UserRoles, as: Assignment[]) => lower(u.email) !== lower(req.requestedBy)
    && canDecide({ email: u.email, userId: u.userId ?? '', assignments: as }, meta, req);
  const scoped = users.filter((u) => can(u, u.assignments.filter((x) => !isGlobal(x))));
  const chosen = scoped.length ? scoped : users.filter((u) => can(u, u.assignments));
  return [...new Set(chosen.map((u) => lower(u.email)))].sort();
}

/** Spec 5.2: approvers hear of new and revised requests, the requester of decisions; comments go to the other side. Never the actor. */
export function recipientsFor(kind: OutboxKind, req: Pick<NotifyRequest, 'requestedBy'>, ds: string[], actor: string): string[] {
  const requester = lower(req.requestedBy);
  const byRequester = lower(actor) === requester;
  const to = kind === 'request.submitted' || kind === 'request.updated' ? ds
    : kind === 'request.decided' ? [requester]
      : kind === 'request.commented' ? (byRequester ? ds : [requester])
        : [];
  return [...new Set(to)].filter((e) => e !== lower(actor));
}

/** `req`: the recipient's one request when `count` is 1, so a bulk action still names it. */
export interface Recipient { to: string; count: number; mine: boolean; req?: NotifyRequest }

function personSubject(kind: OutboxKind, r: Recipient, req: NotifyRequest): string {
  const one = `${req.entityName} ${req.memberCode}`;
  if (kind === 'request.decided') {
    return r.count > 1 ? `${r.count} of your change requests were decided`
      : `Your change request was ${req.state === 'approved' || req.state === 'rejected' ? req.state : 'decided'}: ${one}`;
  }
  if (kind === 'request.commented') return `New comment on change request: ${one}`;
  return r.count > 1 ? `${r.count} change requests waiting in ${req.modelName} / ${req.entityName}` : `Change request waiting: ${one}`;
}

function channelSubject(kind: OutboxKind, count: number, req: NotifyRequest): string {
  const where = `${req.modelName} / ${req.entityName}`;
  if (kind === 'request.decided') return count > 1 ? `${count} change requests decided in ${where}` : `Change request ${req.state}: ${req.entityName} ${req.memberCode}`;
  if (kind === 'request.updated') return `Change request revised: ${req.entityName} ${req.memberCode}`;
  return count > 1 ? `${count} new change requests in ${where}` : `New change request: ${req.entityName} ${req.memberCode}`;
}

/** One message per recipient, plus one for the model's channel when `channel`. `count` > 1 makes it a bulk summary. */
export function buildMessages(x: {
  eventId: number; kind: OutboxKind; count: number; req: NotifyRequest; recipients: Recipient[]; channel: boolean;
  actor: string; appUrl: string; at: Date;
}): NotifyMessage[] {
  const app = x.appUrl.replace(/\/+$/, '');
  const single = x.count === 1;
  const common = {
    kind: x.kind, requestId: single ? x.req.id : null, modelCode: x.req.modelCode, modelName: x.req.modelName,
    entityCode: x.req.entityCode, entityName: x.req.entityName, memberCode: single ? x.req.memberCode : null,
    actor: x.actor, occurredAt: x.at.toISOString(),
  };
  const link = (mine: boolean) => `${app}/#/requests${single ? `/r/${encodeURIComponent(x.req.id)}` : mine ? '/mine' : ''}`;
  const people = x.recipients.map((r): NotifyMessage => {
    if (!single && r.count === 1 && r.req) {
      const one = buildMessages({ ...x, count: 1, req: r.req, recipients: [{ ...r, req: undefined }], channel: false })[0];
      return one;
    }
    return { id: `${x.eventId}:${r.to}`, audience: 'person', to: r.to, ...common, subject: personSubject(x.kind, r, x.req), link: link(r.mine) };
  });
  if (!x.channel) return people;
  return [...people, { id: `${x.eventId}:channel`, audience: 'channel', to: null, ...common, subject: channelSubject(x.kind, x.count, x.req), link: link(false) }];
}

// ---- Delivery: the outbox handler and the Eventstream sender ----

const NOTIFIED = new Set<OutboxKind>(['request.submitted', 'request.updated', 'request.decided', 'request.commented']);
const CHANNEL = new Set<OutboxKind>(['request.submitted', 'request.updated', 'request.decided']);

interface RequestDbRow {
  id: string; modelCode: string; modelName: string; entityCode: string; entityName: string; memberCode: string; state: string;
  requestedBy: string; requestedById: string | null; scope1: string | null; scope2: string | null; scope3: string | null;
  currentScope1: string | null; currentScope2: string | null; currentScope3: string | null; kind: string;
  scopeAttr1: string | null; scopeAttr2: string | null; scopeAttr3: string | null;
}

/** The requests named by `which` (a subquery of ids), so a bulk action of any size is one query (review fix). */
async function loadRequests(rq: sql.Request, which: string): Promise<NotifyRequest[]> {
  const r = await rq.query<RequestDbRow>(`SELECT CAST(c.id AS nvarchar(36)) AS id, c.modelCode, m.name AS modelName, c.entityCode, e.name AS entityName,
      c.memberCode, c.state, c.kind, c.requestedBy, c.requestedById, c.scope1, c.scope2, c.scope3, c.currentScope1, c.currentScope2, c.currentScope3,
      e.scopeAttr1, e.scopeAttr2, e.scopeAttr3
    FROM mdm.ChangeRequest c JOIN mdm.Model m ON m.code = c.modelCode JOIN mdm.Entity e ON e.modelId = m.id AND e.code = c.entityCode
    WHERE c.id IN (${which})
    ORDER BY c.requestedAt, c.id`);
  return r.recordset.map((x) => ({
    id: x.id.toLowerCase(), modelCode: x.modelCode, modelName: x.modelName, entityCode: x.entityCode, entityName: x.entityName,
    memberCode: x.memberCode, state: x.state, requestedBy: x.requestedBy, requestedById: x.requestedById,
    scope: [x.scope1, x.scope2, x.scope3],
    currentScope: x.kind === 'create' ? null : [x.currentScope1, x.currentScope2, x.currentScope3],
    scopeAttrs: [x.scopeAttr1, x.scopeAttr2, x.scopeAttr3],
  }));
}

/** Everyone with a role that may approve somewhere in the model (or globally), grouped per person. */
async function loadApprovers(db: sql.ConnectionPool, modelCode: string): Promise<UserRoles[]> {
  const r = await db.request().input('m', sql.NVarChar(64), modelCode).query<Assignment & { userEmail: string; userId: string | null }>(
    `SELECT userEmail, userId, role, modelCode, entityCode, scope1, scope2, scope3 FROM mdm.RoleAssignment
     WHERE role IN ('administrator', 'approver') AND (modelCode = @m OR modelCode IS NULL)`);
  const by = new Map<string, UserRoles>();
  for (const a of r.recordset) {
    const u = by.get(a.userEmail) ?? { email: a.userEmail, userId: a.userId, assignments: [] };
    u.assignments.push({ role: a.role as Role, modelCode: a.modelCode, entityCode: a.entityCode, scope1: a.scope1, scope2: a.scope2, scope3: a.scope3 });
    by.set(a.userEmail, u);
  }
  return [...by.values()];
}

const actionRequest = (db: sql.ConnectionPool, e: OutboxRow) => db.request().input('a', sql.UniqueIdentifier, e.actionId)
  .input('k', sql.NVarChar(30), e.kind).input('m', sql.NVarChar(64), e.modelCode).input('e', sql.NVarChar(64), e.entityCode);
// This action's events of this kind in this model and entity, above what an earlier summary covered.
const UNCOVERED = `FROM mdm.Outbox o WHERE o.actionId = @a AND o.kind = @k AND o.modelCode = @m AND o.entityCode = @e
  AND o.id > ISNULL((SELECT coveredUpToId FROM mdm.NotificationAction WHERE actionId = @a AND kind = @k AND modelCode = @m AND entityCode = @e), 0)`;

/** The highest event id a bulk summary covers, or null when this event was part of an earlier summary. */
async function uncovered(db: sql.ConnectionPool, e: OutboxRow): Promise<number | null> {
  const r = await actionRequest(db, e).input('id', sql.BigInt, e.id)
    .query<{ mine: number; maxId: string | null }>(`SELECT COUNT(CASE WHEN o.id = @id THEN 1 END) AS mine, MAX(o.id) AS maxId ${UNCOVERED}`);
  return r.recordset[0].mine ? Number(r.recordset[0].maxId) : null;
}

async function markCovered(db: sql.ConnectionPool, e: OutboxRow, upTo: number): Promise<void> {
  await actionRequest(db, e).input('u', sql.BigInt, upTo)
    .query(`MERGE mdm.NotificationAction AS t USING (SELECT @a AS actionId, @k AS kind, @m AS modelCode, @e AS entityCode) AS s
      ON t.actionId = s.actionId AND t.kind = s.kind AND t.modelCode = s.modelCode AND t.entityCode = s.entityCode
      WHEN MATCHED THEN UPDATE SET coveredUpToId = CASE WHEN t.coveredUpToId > @u THEN t.coveredUpToId ELSE @u END
      WHEN NOT MATCHED THEN INSERT (actionId, kind, modelCode, entityCode, coveredUpToId) VALUES (@a, @k, @m, @e, @u);`);
}

/**
 * E5 outbox handler `notify`. Without `send` (no Eventstream configured) it sends nothing and the delivery completes.
 * A failed send throws, so E5 retries; the bulk mark is written only after a successful send (a retry may duplicate, never lose).
 */
export function notifyHandler(db: sql.ConnectionPool, opts: { send?: (ms: NotifyMessage[]) => Promise<void>; appUrl: string }): OutboxHandler {
  return {
    name: 'notify',
    kinds: [...NOTIFIED],
    async handle(e) {
      if (!opts.send || !NOTIFIED.has(e.kind) || !e.changeRequestId || !e.actorEmail) return;
      // A comment written with a decision carries the decision's action id: the decision's message covers it.
      if (e.kind === 'request.commented' && e.actionId) return;
      const on = await db.request().input('m', sql.NVarChar(64), e.modelCode)
        .query<{ enabled: boolean }>('SELECT enabled FROM mdm.NotificationSetting WHERE modelCode = @m');
      if (!on.recordset[0]?.enabled) return;
      const top = e.actionId ? await uncovered(db, e) : e.id;
      if (top === null) return;
      const reqs = e.actionId
        ? await loadRequests(actionRequest(db, e).input('top', sql.BigInt, top), `SELECT o.changeRequestId ${UNCOVERED} AND o.id <= @top`)
        : await loadRequests(db.request().input('r', sql.UniqueIdentifier, e.changeRequestId), '@r');
      if (!reqs.length) return;
      const users = await loadApprovers(db, e.modelCode);
      const counts = new Map<string, Recipient>();
      for (const rq of reqs) {
        const ds = e.kind === 'request.decided' ? [] : deciders(users, rq);
        for (const to of recipientsFor(e.kind, rq, ds, e.actorEmail)) {
          const prev = counts.get(to);
          const mine = to === rq.requestedBy.toLowerCase();
          counts.set(to, prev ? { ...prev, count: prev.count + 1, req: undefined } : { to, count: 1, mine, req: rq });
        }
      }
      const ms = buildMessages({
        eventId: e.id, kind: e.kind, count: reqs.length, req: reqs[0], recipients: [...counts.values()],
        channel: CHANNEL.has(e.kind), actor: e.actorEmail, appUrl: opts.appUrl, at: e.at,
      });
      if (ms.length) await opts.send(ms);
      if (e.actionId) await markCovered(db, e, top);
    },
  };
}

/** Event Hubs SAS token for `uri`, valid for 10 minutes from `now` (seconds). */
export function sasToken(uri: string, keyName: string, key: string, now = Math.floor(Date.now() / 1000)): string {
  const sr = encodeURIComponent(uri);
  const se = now + 600;
  const sig = encodeURIComponent(createHmac('sha256', key).update(`${sr}\n${se}`).digest('base64'));
  return `SharedAccessSignature sr=${sr}&sig=${sig}&se=${se}&skn=${keyName}`;
}

/** Sends each message to an Eventstream custom endpoint (Event Hubs REST, SAS key); throws on a non-2xx answer or after 10 s. */
export function eventstreamSender(connectionString: string, doFetch: typeof fetch = fetch): (ms: NotifyMessage[]) => Promise<void> {
  const cs = Object.fromEntries(connectionString.split(';').filter(Boolean).map((p) => { const i = p.indexOf('='); return [p.slice(0, i), p.slice(i + 1)]; }));
  if (!cs.Endpoint || !cs.EntityPath || !cs.SharedAccessKeyName || !cs.SharedAccessKey) throw new Error('MDM_NOTIFY_EVENTSTREAM is not an Event Hubs connection string');
  const uri = `https://${cs.Endpoint.replace(/^sb:\/\//, '').replace(/\/$/, '')}/${cs.EntityPath}`;
  return async (ms) => {
    for (const m of ms) {
      const r = await doFetch(`${uri}/messages?api-version=2014-01`, {
        method: 'POST', signal: AbortSignal.timeout(10_000), body: JSON.stringify(m),
        headers: { Authorization: sasToken(uri, cs.SharedAccessKeyName, cs.SharedAccessKey), 'Content-Type': 'application/json' },
      });
      if (r.status < 200 || r.status >= 300) throw new Error(`Eventstream answered ${r.status}`);
    }
  };
}
