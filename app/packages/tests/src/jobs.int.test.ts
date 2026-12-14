import { beforeAll, describe, expect, test } from 'vitest';
import type { Result } from '@rayfin-app/shared';
import { dispatchOutbox, retryDead, type OutboxHandler, type OutboxRow } from '../../functions/src/mdm/jobs.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

// Dispatcher and job runner tests share this file so outbox processing never runs in two places at once.
const m = uniqueCode('jb');
let admin: TestClient;
let version = 0;

const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.field}:${e.code}`).join());
  return r.value;
};
const attr = (x: Record<string, unknown>) => ({
  name: String(x.code), mandatory: false, defaultValue: null, displayWidth: null, description: null, reference: null, ...x,
}) as never;

/** Edits member J1 and returns the id of the event it wrote. */
async function newEvent(): Promise<number> {
  value(await admin.functions.updateMember.invoke({ input: { modelCode: m, entityCode: 'Item', code: 'J1', expectedVersion: version, values: { color: `c${version}` } } }));
  version += 1;
  const r = await (await sqlAdmin()).request().input('m', m).query<{ id: string }>('SELECT MAX(id) AS id FROM mdm.Outbox WHERE modelCode = @m');
  return Number(r.recordset[0].id);
}
const eventState = async (id: number) => (await (await sqlAdmin()).request().input('id', id)
  .query<{ state: string }>('SELECT state FROM mdm.Outbox WHERE id = @id')).recordset[0].state;
const delivery = async (id: number, handler: string) => (await (await sqlAdmin()).request().input('id', id).input('h', handler)
  .query<{ state: string; attempts: number; mins: number }>(`SELECT state, attempts, DATEDIFF(second, SYSUTCDATETIME(), nextAttemptAt) / 60.0 AS mins
    FROM mdm.OutboxDelivery WHERE eventId = @id AND handler = @h`)).recordset[0];

/** A handler that records calls for this file's events, and fails them while `failing` is set; others' events pass. */
function fake(name: string) {
  const h = {
    name, calls: [] as number[], failing: false,
    async handle(e: OutboxRow) {
      if (e.modelCode !== m) return;
      h.calls.push(e.id);
      if (h.failing) throw new Error(`${name} is down`);
    },
  };
  return h satisfies OutboxHandler;
}
const dispatch = async (hs: OutboxHandler[], deadline = Date.now() + 60_000) => dispatchOutbox(await sqlApp(), hs, deadline);

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: 'Jobs' } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Item', name: 'Item', isReference: false } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Item', attribute: attr({ code: 'color', dataType: 'text', length: 20 }) } }));
  value(await admin.functions.createMember.invoke({ input: { modelCode: m, entityCode: 'Item', code: 'J1', values: { color: 'c0' } } }));
  version = 1;
});

describe('dispatchOutbox', () => {
  test('with no handlers events become done', async () => {
    const id = await newEvent();
    const r = await dispatch([]);
    expect(r.complete).toBe(true);
    expect(await eventState(id)).toBe('done');
  });

  test('a failing handler backs off and does not block the other', async () => {
    const a = fake('A');
    const b = fake('B');
    b.failing = true;
    const id = await newEvent();
    await dispatch([a, b]);
    expect((await delivery(id, 'A')).state).toBe('done');
    const d = await delivery(id, 'B');
    expect(d).toMatchObject({ state: 'pending', attempts: 1 });
    expect(d.mins).toBeGreaterThan(0.9);
    expect(d.mins).toBeLessThanOrEqual(1);
    expect(await eventState(id)).toBe('pending');
    a.calls.length = 0;
    b.calls.length = 0;
    await dispatch([a, b]);
    expect(a.calls).not.toContain(id);
    expect(b.calls).not.toContain(id);
  });

  test('ten failures make the delivery and the event dead', async () => {
    const a = fake('A');
    const b = fake('B');
    b.failing = true;
    const id = await newEvent();
    await dispatch([a, b]);
    await (await sqlAdmin()).request().input('id', id)
      .query(`UPDATE mdm.OutboxDelivery SET attempts = 9, nextAttemptAt = DATEADD(minute, -1, SYSUTCDATETIME()) WHERE eventId = @id AND handler = 'B'`);
    await dispatch([a, b]);
    expect(await delivery(id, 'B')).toMatchObject({ state: 'dead', attempts: 10 });
    expect(await eventState(id)).toBe('dead');
  });

  test('retryDead sends only to the handler that failed', async () => {
    const a = fake('A');
    const b = fake('B');
    b.failing = true;
    const id = await newEvent();
    await dispatch([a, b]);
    await (await sqlAdmin()).request().input('id', id)
      .query(`UPDATE mdm.OutboxDelivery SET attempts = 9, nextAttemptAt = DATEADD(minute, -1, SYSUTCDATETIME()) WHERE eventId = @id AND handler = 'B'`);
    await dispatch([a, b]);
    expect(await retryDead(await sqlApp(), { id })).toBe(1);
    a.calls.length = 0;
    b.calls.length = 0;
    b.failing = false;
    await dispatch([a, b]);
    expect(a.calls).not.toContain(id);
    expect(b.calls).toEqual([id]);
    expect(await eventState(id)).toBe('done');
  });

  test('a deadline in the past processes nothing', async () => {
    const id = await newEvent();
    const r = await dispatch([], Date.now() - 1);
    expect(r.complete).toBe(false);
    expect(await eventState(id)).toBe('pending');
    await dispatch([]);
  });
});
