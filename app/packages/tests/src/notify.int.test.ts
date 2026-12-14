import { beforeAll, beforeEach, expect, test } from 'vitest';
import type { Result } from '@rayfin-app/shared';
import { dispatchOutbox } from '../../functions/src/mdm/jobs.js';
import { notifyHandler, type NotifyMessage } from '../../functions/src/mdm/notify.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

// Runs the outbox like jobs.int does, so it must not overlap with other dispatching files (fileParallelism is off).
const m = uniqueCode('nt');
const off = uniqueCode('nf');
let admin: TestClient;
let req1: TestClient;
let req2: TestClient;
const versions: Record<string, number> = {};

const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.field}:${e.code}`).join());
  return r.value;
};
const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;

let sent: NotifyMessage[] = [];
let failing = false;
const send = async (ms: NotifyMessage[]) => {
  if (failing) throw new Error('Eventstream answered 500');
  sent.push(...ms.filter((x) => x.modelCode === m || x.modelCode === off));
};
const dispatch = async (opts: { send?: typeof send } = { send }) =>
  dispatchOutbox(await sqlApp(), [notifyHandler(await sqlApp(), { ...opts, appUrl: 'https://app.example.com' })], Date.now() + 60_000);
const people = () => sent.filter((x) => x.audience === 'person').map((x) => [x.to, x.subject]);
const channel = () => sent.filter((x) => x.audience === 'channel').map((x) => x.subject);

async function setup(model: string, name: string) {
  value(await admin.functions.createModel.invoke({ input: { code: model, name } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: model, code: 'Item', name: 'Item', isReference: false } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: model, entityCode: 'Item', attribute: attr({ code: 'color', dataType: 'text', length: 20 }) } }));
  for (const c of ['A1', 'A2', 'A3', 'A4', 'A5']) {
    value(await admin.functions.createMember.invoke({ input: { modelCode: model, entityCode: 'Item', code: c, values: { color: 'x' } } }));
    versions[`${model}.${c}`] = 1;
  }
  value(await admin.functions.setEditMode.invoke({ input: { modelCode: model, entityCode: 'Item', editMode: 'approval' } }));
}
const submit = async (c: TestClient, code: string, model = m) => value(await c.functions.submitChangeRequest.invoke({
  input: { modelCode: model, entityCode: 'Item', code, kind: 'update', baseVersion: versions[`${model}.${code}`], values: { color: `c${Date.now()}` } } }));

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  await setup(m, 'Notify');
  await setup(off, 'Silent');
  for (const model of [m, off]) {
    await grant('ap.nt@example.com', 'approver', { model });
    await grant('req1.nt@example.com', 'requestor', { model });
    await grant('req2.nt@example.com', 'requestor', { model });
  }
  req1 = await signInAs('req1.nt@example.com');
  req2 = await signInAs('req2.nt@example.com');
  await (await sqlAdmin()).request().input('m', m)
    .query(`INSERT INTO mdm.NotificationSetting (modelCode, enabled, changedBy) VALUES (@m, 1, 'test')`);
  await dispatch({}); // drain setup events without sending
});

beforeEach(() => {
  sent = [];
  failing = false;
});

test('a submitted request notifies its approver and the channel, never the requester', async () => {
  const r = await submit(req1, 'A1');
  await dispatch();
  expect(people()).toEqual([['ap.nt@example.com', 'Change request waiting: Item A1']]);
  expect(channel()).toEqual(['New change request: Item A1']);
  expect(sent[0].link).toBe(`https://app.example.com/#/requests/r/${r.id.toLowerCase()}`);
  value(await req1.functions.withdrawChangeRequest.invoke({ input: { id: r.id, expectedRevision: 1 } }));
  sent = [];
  await dispatch();
  expect(sent).toEqual([]);
});

test('a model with notifications off sends nothing', async () => {
  const r = await submit(req1, 'A1', off);
  await dispatch();
  expect(sent).toEqual([]);
  value(await req1.functions.withdrawChangeRequest.invoke({ input: { id: r.id, expectedRevision: 1 } }));
});

test('a grid save of three rows sends one summary per approver and one channel post', async () => {
  const saved = value(await req1.functions.submitChangeRequests.invoke({ input: { modelCode: m, entityCode: 'Item', channel: 'grid',
    rows: ['A2', 'A3', 'A4'].map((code) => ({ code, expectedVersion: versions[`${m}.${code}`], values: { color: 'g' } })) } }));
  expect(saved.every((s) => s.ok)).toBe(true);
  await dispatch();
  expect(people()).toEqual([['ap.nt@example.com', '3 change requests waiting in Notify / Item']]);
  expect(channel()).toEqual(['3 new change requests in Notify / Item']);
  expect(sent[0].link).toBe('https://app.example.com/#/requests');
});

test('a bulk decision with a note sends one summary per requester and no comment messages', async () => {
  const mine = await (await sqlAdmin()).request().input('m', m)
    .query<{ id: string; revision: number }>(`SELECT CAST(id AS nvarchar(36)) AS id, revision FROM mdm.ChangeRequest WHERE modelCode = @m AND state = 'pending'`);
  const other = await submit(req2, 'A5');
  await dispatch();
  sent = [];
  const items = [...mine.recordset.map((x) => ({ id: x.id, expectedRevision: x.revision })), { id: other.id, expectedRevision: 1 }];
  value(await admin.functions.decideChangeRequests.invoke({ input: { items, decision: 'reject', comment: 'not now' } }));
  await dispatch();
  expect(people().sort()).toEqual([
    ['req1.nt@example.com', '3 of your change requests were decided'],
    ['req2.nt@example.com', 'Your change request was rejected: Item A5'],
  ]);
  expect(channel()).toEqual(['4 change requests decided in Notify / Item']);
  expect(sent.some((x) => x.kind === 'request.commented')).toBe(false);
});

test('a bulk decision across models respects each model setting and channel', async () => {
  await (await sqlAdmin()).request().input('m', m).input('o', off).query(`UPDATE mdm.ChangeRequest SET state = 'withdrawn' WHERE modelCode IN (@m, @o) AND state = 'pending'`);
  const on = await submit(req1, 'A3');
  const silent = await submit(req2, 'A3', off);
  await dispatch();
  sent = [];
  value(await admin.functions.decideChangeRequests.invoke({ input: { items: [{ id: silent.id, expectedRevision: 1 }, { id: on.id, expectedRevision: 1 }], decision: 'reject', comment: 'not now' } }));
  await dispatch();
  expect(people()).toEqual([['req1.nt@example.com', 'Your change request was rejected: Item A3']]);
  expect(sent.filter((x) => x.audience === 'channel').map((x) => [x.modelCode, x.subject])).toEqual([[m, 'Change request rejected: Item A3']]);
});

test('a bulk action larger than 2,100 requests still sends its summary', async () => {
  const db = await sqlAdmin();
  const action = (await db.request().query<{ a: string }>('SELECT CAST(NEWID() AS nvarchar(36)) AS a')).recordset[0].a;
  await db.request().input('m', m).input('a', action).query(`
    WITH n AS (SELECT TOP (2200) ROW_NUMBER() OVER (ORDER BY (SELECT 1)) AS i FROM sys.all_objects a CROSS JOIN sys.all_objects b)
    INSERT INTO mdm.ChangeRequest (modelCode, entityCode, memberCode, kind, state, proposed, requestedBy, requestedAt, updatedAt, batchId)
    SELECT @m, 'Item', CONCAT('BIG', i), 'create', 'pending', '{}', 'req1.nt@example.com', SYSUTCDATETIME(), SYSUTCDATETIME(), @a FROM n;
    INSERT INTO mdm.Outbox (kind, modelCode, entityCode, memberCode, changeRequestId, actorEmail, channel, actionId)
    SELECT 'request.submitted', modelCode, entityCode, memberCode, id, requestedBy, 'import', @a FROM mdm.ChangeRequest WHERE batchId = @a;`);
  while (!(await dispatch()).complete); // the summary goes with the first event; the rest only need closing
  expect(people()).toEqual([['ap.nt@example.com', '2200 change requests waiting in Notify / Item']]);
  await db.request().input('a', action).query(`UPDATE mdm.ChangeRequest SET state = 'withdrawn' WHERE batchId = @a`);
}, 300_000);

test('a row of a bulk action committed after its summary gets a summary of its own', async () => {
  const saved = value(await req1.functions.submitChangeRequests.invoke({ input: { modelCode: m, entityCode: 'Item', channel: 'grid',
    rows: ['A2', 'A3'].map((code) => ({ code, expectedVersion: versions[`${m}.${code}`], values: { color: 'h' } })) } }));
  await dispatch();
  expect(people()).toEqual([['ap.nt@example.com', '2 change requests waiting in Notify / Item']]);
  sent = [];
  const first = saved[0];
  if (!first.ok) throw new Error('row failed');
  await (await sqlAdmin()).request().input('id', first.request.id).query(`INSERT INTO mdm.Outbox (kind, modelCode, entityCode, memberCode, changeRequestId, actorEmail, channel, actionId)
    SELECT TOP 1 kind, modelCode, entityCode, memberCode, changeRequestId, actorEmail, channel, actionId FROM mdm.Outbox
    WHERE changeRequestId = @id AND kind = 'request.submitted' ORDER BY id DESC`);
  await dispatch();
  expect(people()).toEqual([['ap.nt@example.com', 'Change request waiting: Item A2']]);
});

test('a failing Eventstream leaves the delivery pending for a retry', async () => {
  await (await sqlAdmin()).request().input('m', m).query(`UPDATE mdm.ChangeRequest SET state = 'withdrawn' WHERE modelCode = @m AND state = 'pending'`);
  const r = await submit(req2, 'A1');
  failing = true;
  await dispatch();
  const d = await (await sqlAdmin()).request().input('id', r.id).query<{ state: string; attempts: number }>(`SELECT d.state, d.attempts
    FROM mdm.OutboxDelivery d JOIN mdm.Outbox o ON o.id = d.eventId WHERE o.changeRequestId = @id AND o.kind = 'request.submitted' AND d.handler = 'notify'`);
  expect(d.recordset[0]).toEqual({ state: 'pending', attempts: 1 });
});

test('without an Eventstream configured the handler sends nothing and completes', async () => {
  await (await sqlAdmin()).request().query(`UPDATE mdm.OutboxDelivery SET nextAttemptAt = DATEADD(minute, -1, SYSUTCDATETIME()) WHERE handler = 'notify' AND state = 'pending'`);
  const r = await dispatch({});
  expect(r.complete).toBe(true);
  expect(sent).toEqual([]);
  const left = await (await sqlAdmin()).request().input('m', m)
    .query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.Outbox WHERE modelCode = @m AND state = 'pending'`);
  expect(left.recordset[0].n).toBe(0);
});

test('a model administrator switches notifications on and off; a requestor may not', async () => {
  await grant('madmin.nt@example.com', 'administrator', { model: off });
  const madmin = await signInAs('madmin.nt@example.com');
  expect(value(await madmin.functions.getNotifications.invoke({ input: { modelCode: off } }))).toEqual({ modelCode: off, enabled: false, changedBy: null, changedAt: null });
  const on = value(await madmin.functions.setNotifications.invoke({ input: { modelCode: off, enabled: true } }));
  expect(on).toMatchObject({ modelCode: off, enabled: true, changedBy: 'madmin.nt@example.com' });
  expect(value(await madmin.functions.setNotifications.invoke({ input: { modelCode: off, enabled: false } })).enabled).toBe(false);
  const log = await (await sqlAdmin()).request().input('m', off)
    .query<{ action: string; after: string }>(`SELECT action, [after] FROM mdm.SecurityLog WHERE modelCode = @m AND action = 'notifications' ORDER BY id`);
  expect(log.recordset.map((x) => JSON.parse(x.after).enabled)).toEqual([true, false]);
  await expect(req1.functions.setNotifications.invoke({ input: { modelCode: off, enabled: true } })).rejects.toThrow(/Forbidden/);
});
