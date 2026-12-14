import { beforeAll, beforeEach, expect, test } from 'vitest';
import { raiseAlerts } from '../../functions/src/mdm/alerts.js';
import type { NotifyMessage } from '../../functions/src/mdm/notify.js';
import { signInAs } from './client.js';
import { grant } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

let sent: NotifyMessage[] = [];
const send = async (ms: NotifyMessage[]) => { sent.push(...ms); };
const f = (ref: string, functionName = 'publishEntity') => ({ ref: `${ref}-${Date.now()}`, functionName, at: '2026-12-14T10:00:00.000Z' });

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
});
beforeEach(() => { sent = []; });

test('a new failure notifies every global administrator once', async () => {
  const x = f('x');
  const r = await raiseAlerts(await sqlApp(), [x], { send, appUrl: 'https://app.example.com' });
  expect(r).toMatchObject({ received: 1, new: 1 });
  expect(r.notified).toBe(sent.length);
  expect(sent.map((m) => m.to)).toContain('admin@example.com');
  expect(sent.every((m) => m.subject === '1 failed call in Fabric MDM: publishEntity')).toBe(true);
  sent = [];
  expect(await raiseAlerts(await sqlApp(), [x], { send, appUrl: '' })).toEqual({ received: 1, new: 0, notified: 0 });
  expect(sent).toEqual([]);
});

test('a failed send records nothing, so the next check retries', async () => {
  const y = f('y');
  await expect(raiseAlerts(await sqlApp(), [y], { send: () => Promise.reject(new Error('Eventstream answered 500')), appUrl: '' })).rejects.toThrow('500');
  expect((await raiseAlerts(await sqlApp(), [y], { send, appUrl: '' })).new).toBe(1);
});

test('without an Eventstream the failures are recorded and nothing is sent', async () => {
  const z = f('z');
  expect(await raiseAlerts(await sqlApp(), [z], { appUrl: '' })).toEqual({ received: 1, new: 1, notified: 0 });
  expect((await raiseAlerts(await sqlApp(), [z], { send, appUrl: '' })).new).toBe(0);
});

test('records older than 7 days are dropped', async () => {
  await (await sqlAdmin()).request().query(`INSERT INTO mdm.Alert (ref, functionName, occurredAt, raisedAt)
    VALUES ('old-alert', 'x', '2026-01-01', DATEADD(day, -8, SYSUTCDATETIME()))`);
  await raiseAlerts(await sqlApp(), [], { appUrl: '' });
  const n = await (await sqlAdmin()).request().query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.Alert WHERE ref = 'old-alert'`);
  expect(n.recordset[0].n).toBe(0);
});

test('only a global administrator may raise alerts', async () => {
  await grant('steward.al@example.com', 'steward', { model: 'nomodel' });
  const s = await signInAs('steward.al@example.com');
  await expect(s.functions.raiseAlerts.invoke({ input: { failures: [] } })).rejects.toThrow(/Forbidden/);
  const a = await signInAs('admin@example.com');
  const r = await a.functions.raiseAlerts.invoke({ input: { failures: [f('fn')] } });
  expect(r.ok && r.value.new).toBe(1);
});
