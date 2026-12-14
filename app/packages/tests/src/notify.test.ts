import { describe, expect, test } from 'vitest';
import type { ScopeAttrs } from '@rayfin-app/shared';
import type { Assignment } from '../../functions/src/db.js';
import { buildMessages, deciders, recipientsFor, type NotifyRequest, type UserRoles } from '../../functions/src/mdm/notify.js';

const a = (role: Assignment['role'], model: string | null, scope1: string | null = null): Assignment =>
  ({ role, modelCode: model, entityCode: null, scope1, scope2: null, scope3: null });
const user = (email: string, ...assignments: Assignment[]): UserRoles => ({ email, userId: null, assignments });
const req: NotifyRequest = {
  id: 'r1', modelCode: 'crm', modelName: 'CRM', entityCode: 'Customer', entityName: 'Customer', memberCode: 'C-1',
  requestedBy: 'req@example.com', requestedById: null, scope: ['north', null, null], currentScope: ['north', null, null],
  scopeAttrs: ['region', null, null] as ScopeAttrs, state: 'pending',
};

describe('deciders', () => {
  test('approvers whose scope covers the request, not those of another scope', () => {
    const users = [user('north@example.com', a('approver', 'crm', 'north')), user('south@example.com', a('approver', 'crm', 'south'))];
    expect(deciders(users, req)).toEqual(['north@example.com']);
  });
  test('the requester never counts, even as an approver', () => {
    expect(deciders([user('req@example.com', a('approver', 'crm'))], req)).toEqual([]);
  });
  test('global administrators only when nobody else can decide', () => {
    const admin = user('global@example.com', a('administrator', null));
    expect(deciders([admin, user('ap@example.com', a('approver', 'crm'))], req)).toEqual(['ap@example.com']);
    expect(deciders([admin, user('req@example.com', a('administrator', 'crm'))], req)).toEqual(['global@example.com']);
  });
  test('a model administrator decides', () => {
    expect(deciders([user('madmin@example.com', a('administrator', 'crm'))], req)).toEqual(['madmin@example.com']);
  });
});

describe('recipientsFor', () => {
  const ds = ['ap1@example.com', 'ap2@example.com'];
  test('submitted and updated go to the deciders without the actor', () => {
    expect(recipientsFor('request.submitted', req, ds, 'req@example.com')).toEqual(ds);
    expect(recipientsFor('request.updated', req, ds, 'ap1@example.com')).toEqual(['ap2@example.com']);
  });
  test('decided goes to the requester', () => {
    expect(recipientsFor('request.decided', req, ds, 'ap1@example.com')).toEqual(['req@example.com']);
  });
  test('a comment by an approver goes to the requester, by the requester to the deciders', () => {
    expect(recipientsFor('request.commented', req, ds, 'ap1@example.com')).toEqual(['req@example.com']);
    expect(recipientsFor('request.commented', req, ds, 'REQ@example.com')).toEqual(ds);
  });
  test('withdrawn notifies nobody', () => {
    expect(recipientsFor('request.withdrawn', req, ds, 'req@example.com')).toEqual([]);
  });
});

describe('buildMessages', () => {
  const base = { eventId: 7, at: new Date('2026-12-14T10:00:00Z'), appUrl: 'https://app.example.com/', actor: 'req@example.com', req };
  test('a single request: one message per person and one channel post, deep link, no values', () => {
    const ms = buildMessages({ ...base, kind: 'request.submitted', count: 1, recipients: [{ to: 'ap@example.com', count: 1, mine: false }], channel: true });
    expect(ms.map((x) => [x.audience, x.to, x.id])).toEqual([['person', 'ap@example.com', '7:ap@example.com'], ['channel', null, '7:channel']]);
    expect(ms[0].link).toBe('https://app.example.com/#/requests/r/r1');
    expect(ms[0].subject).toBe('Change request waiting: Customer C-1');
    expect(ms[0]).toMatchObject({ requestId: 'r1', modelCode: 'crm', memberCode: 'C-1', kind: 'request.submitted', occurredAt: '2026-12-14T10:00:00.000Z' });
    expect(Object.keys(ms[0]).sort()).toEqual(['actor', 'audience', 'entityCode', 'entityName', 'id', 'kind', 'link', 'memberCode', 'modelCode',
      'modelName', 'occurredAt', 'requestId', 'subject', 'to']);
  });
  test('a bulk submit: a summary with the count and the inbox link', () => {
    const ms = buildMessages({ ...base, kind: 'request.submitted', count: 12, recipients: [{ to: 'ap@example.com', count: 12, mine: false }], channel: true });
    expect(ms[0].subject).toBe('12 change requests waiting in CRM / Customer');
    expect(ms[0].link).toBe('https://app.example.com/#/requests');
    expect(ms[0].requestId).toBeNull();
    expect(ms[0].memberCode).toBeNull();
    expect(ms[1].subject).toBe('12 new change requests in CRM / Customer');
  });
  test('a bulk decision: the requester sees their count and their own list', () => {
    const ms = buildMessages({ ...base, kind: 'request.decided', count: 5, recipients: [{ to: 'req@example.com', count: 3, mine: true }], channel: false });
    expect(ms).toHaveLength(1);
    expect(ms[0].subject).toBe('3 of your change requests were decided');
    expect(ms[0].link).toBe('https://app.example.com/#/requests/mine');
  });
  test('a single decision names the outcome', () => {
    const ms = buildMessages({ ...base, kind: 'request.decided', count: 1, req: { ...req, state: 'rejected' },
      recipients: [{ to: 'req@example.com', count: 1, mine: true }], channel: false });
    expect(ms[0].subject).toBe('Your change request was rejected: Customer C-1');
  });
});
