// E7 notifications: who hears about a change-request event, and what the message to the Eventstream says.
// Keys and names only, never attribute values or comment text: a Teams channel is readable by people without MDM roles.
import type { OutboxKind, ScopeAttrs } from '@rayfin-app/shared';
import type { Assignment } from '../db.js';
import { canDecide, type RequestScope } from './change-requests.js';

export interface NotifyRequest extends RequestScope {
  id: string; modelCode: string; modelName: string; entityCode: string; entityName: string; memberCode: string;
  scopeAttrs: ScopeAttrs; state: string;
}
export interface UserRoles { email: string; userId: string | null; assignments: Assignment[] }

export interface NotifyMessage {
  id: string; audience: 'person' | 'channel'; to: string | null; kind: OutboxKind; requestId: string | null;
  modelCode: string; modelName: string; entityCode: string; entityName: string; memberCode: string | null;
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

export interface Recipient { to: string; count: number; mine: boolean }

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
  const people = x.recipients.map((r): NotifyMessage => ({
    id: `${x.eventId}:${r.to}`, audience: 'person', to: r.to, ...common, subject: personSubject(x.kind, r, x.req), link: link(r.mine),
  }));
  if (!x.channel) return people;
  return [...people, { id: `${x.eventId}:channel`, audience: 'channel', to: null, ...common, subject: channelSubject(x.kind, x.count, x.req), link: link(false) }];
}
