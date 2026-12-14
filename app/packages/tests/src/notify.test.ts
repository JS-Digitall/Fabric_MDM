import { describe, expect, test } from 'vitest';
import type { ScopeAttrs } from '@rayfin-app/shared';
import type { Assignment } from '../../functions/src/db.js';
import { createHmac } from 'node:crypto';
import { buildMessages, deciders, eventstreamSender, recipientsFor, sasToken, type NotifyRequest, type UserRoles } from '../../functions/src/mdm/notify.js';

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

describe('eventstreamSender', () => {
  const cs = 'Endpoint=sb://es-1.servicebus.windows.net/;SharedAccessKeyName=key_1;SharedAccessKey=c2VjcmV0;EntityPath=es_1';
  const msg = { id: '1:a@example.com' } as never;
  test('posts each message to the entity with a SAS token', async () => {
    const calls: [string, RequestInit][] = [];
    const send = eventstreamSender(cs, (async (url: string, init: RequestInit) => { calls.push([url, init]); return new Response(null, { status: 201 }); }) as never);
    await send([msg, msg]);
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toBe('https://es-1.servicebus.windows.net/es_1/messages?api-version=2014-01');
    expect(String((calls[0][1].headers as Record<string, string>).Authorization)).toMatch(/^SharedAccessSignature sr=https%3A%2F%2Fes-1.servicebus.windows.net%2Fes_1&sig=.+&se=\d+&skn=key_1$/);
  });
  test('a non-2xx answer throws so the outbox retries', async () => {
    const send = eventstreamSender(cs, (async () => new Response('nope', { status: 401 })) as never);
    await expect(send([msg])).rejects.toThrow('Eventstream answered 401');
  });
  test('a malformed connection string is refused', () => {
    expect(() => eventstreamSender('Endpoint=sb://x/')).toThrow(/connection string/);
  });
  test('the SAS signature is HMAC-SHA256 of the encoded uri and expiry', () => {
    expect(sasToken('https://h/e', 'k', 'secret', 1000)).toBe(
      'SharedAccessSignature sr=https%3A%2F%2Fh%2Fe&sig=' + encodeURIComponent(createHmac('sha256', 'secret').update('https%3A%2F%2Fh%2Fe\n1600').digest('base64')) + '&se=1600&skn=k');
  });
});
