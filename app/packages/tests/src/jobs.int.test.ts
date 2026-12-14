import { beforeAll, describe, expect, test } from 'vitest';
import type { Result } from '@rayfin-app/shared';
import { dispatchOutbox, retryDead, type OutboxHandler, type OutboxRow } from '../../functions/src/mdm/jobs.js';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';
import { APP_USER, sqlAdmin, sqlApp } from './sql.js';

// Dispatcher and job runner tests share this file so outbox processing never runs in two places at once.
const m = uniqueCode('jb');
let admin: TestClient;
let steward: TestClient;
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
  await grant('steward.jb@example.com', 'steward', { model: m });
  steward = await signInAs('steward.jb@example.com');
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

  test("one handler's dead delivery does not stop another's retries", async () => {
    const a = fake('A');
    const b = fake('B');
    a.failing = true;
    b.failing = true;
    const id = await newEvent();
    await dispatch([a, b]);
    await (await sqlAdmin()).request().input('id', id)
      .query(`UPDATE mdm.OutboxDelivery SET attempts = 9, nextAttemptAt = DATEADD(minute, -1, SYSUTCDATETIME()) WHERE eventId = @id AND handler = 'A'`);
    await dispatch([a, b]);
    expect((await delivery(id, 'A')).state).toBe('dead');
    expect((await delivery(id, 'B')).state).toBe('pending');
    expect(await eventState(id)).toBe('pending');
    await (await sqlAdmin()).request().input('id', id)
      .query(`UPDATE mdm.OutboxDelivery SET nextAttemptAt = DATEADD(minute, -1, SYSUTCDATETIME()) WHERE eventId = @id AND handler = 'B'`);
    b.failing = false;
    b.calls.length = 0;
    await dispatch([a, b]);
    expect(b.calls).toEqual([id]);
    expect(await eventState(id)).toBe('dead');
  });

  test('a deadline in the past processes nothing', async () => {
    const id = await newEvent();
    const r = await dispatch([], Date.now() - 1);
    expect(r.complete).toBe(false);
    expect(await eventState(id)).toBe('pending');
    await dispatch([]);
  });
});

describe('runJobs', () => {
  const run = (input: { jobs?: ('outbox' | 'retention')[]; force?: boolean } = {}) => admin.functions.runJobs.invoke({ input });
  const status = async () => admin.functions.listJobs.invoke({ input: {} });
  const job = async (name: string) => (await status()).jobs.find((j) => j.name === name)!;
  const names = (o: { name: string }[]) => o.map((x) => x.name);

  test('retention runs only when due', async () => {
    expect(names(await run())).toEqual(['outbox', 'retention']);
    expect(names(await run())).toEqual(['outbox']);
    expect(names(await run({ force: true }))).toEqual(['outbox', 'retention']);
  });

  test('a steward cannot run or see jobs', async () => {
    await expect(steward.functions.runJobs.invoke({ input: {} })).rejects.toThrow(/Forbidden/);
    await expect(steward.functions.listJobs.invoke({ input: {} })).rejects.toThrow(/Forbidden/);
  });

  test('runJobs dispatches pending events and records the outcome', async () => {
    const id = await newEvent();
    const out = await run({ jobs: ['outbox'] });
    expect(out).toMatchObject([{ name: 'outbox', outcome: 'ok' }]);
    expect(await eventState(id)).toBe('done');
    expect(await job('outbox')).toMatchObject({ lastOutcome: 'ok', lastRunBy: 'admin@example.com', running: false, enabled: true });
    expect((await status()).outbox.pending).toBe(0);
  });

  test('a leased job is skipped', async () => {
    const db = await sqlAdmin();
    await db.request().query(`UPDATE mdm.Job SET leaseUntil = DATEADD(minute, 5, SYSUTCDATETIME()) WHERE name = 'retention'`);
    try {
      expect(await job('retention')).toMatchObject({ running: true });
      expect(await run({ jobs: ['retention'], force: true })).toMatchObject([{ name: 'retention', outcome: 'skipped' }]);
    } finally {
      await db.request().query(`UPDATE mdm.Job SET leaseUntil = NULL WHERE name = 'retention'`);
    }
  });

  test('a failing job is recorded, the others still run, and the call fails', async () => {
    const db = await sqlAdmin();
    expect((await admin.functions.setRetention.invoke({ input: { category: 'securityLog', keepDays: 400 } })).ok).toBe(true);
    await db.request().query(`DENY EXECUTE ON mdm.PurgeSecurityLog TO ${APP_USER}`);
    try {
      await expect(run({ force: true })).rejects.toThrow(/Jobs failed: retention/);
      expect(await job('retention')).toMatchObject({ lastOutcome: 'failed', running: false });
      expect(JSON.stringify((await job('retention')).lastResult)).toMatch(/permission/i);
      expect(await job('outbox')).toMatchObject({ lastOutcome: 'ok' });
    } finally {
      await db.request().query(`GRANT EXECUTE ON mdm.PurgeSecurityLog TO ${APP_USER}`);
      await admin.functions.setRetention.invoke({ input: { category: 'securityLog', keepDays: null } });
    }
  });

  test('disabled jobs do not run, and enabling is logged', async () => {
    expect(await admin.functions.setJobEnabled.invoke({ input: { name: 'outbox', enabled: false } })).toMatchObject({ ok: true, value: { enabled: false } });
    try {
      expect(names(await run({ force: true }))).toEqual(['retention']);
      const log = await (await sqlAdmin()).request().query<{ after: string }>(
        `SELECT TOP 1 [after] FROM mdm.SecurityLog WHERE action = 'jobs' AND byEmail = 'admin@example.com' ORDER BY id DESC`);
      expect(JSON.parse(log.recordset[0].after)).toEqual({ name: 'outbox', enabled: false });
    } finally {
      await admin.functions.setJobEnabled.invoke({ input: { name: 'outbox', enabled: true } });
    }
  });

  test('unknown job names are refused', async () => {
    await expect(admin.functions.runJobs.invoke({ input: { jobs: ['nope' as 'outbox'] } })).rejects.toThrow(/Unknown job/);
  });

  test('retryOutbox needs exactly one of id or dead', async () => {
    expect(await admin.functions.retryOutbox.invoke({ input: {} })).toMatchObject({ ok: false });
    expect(await admin.functions.retryOutbox.invoke({ input: { id: 1, dead: true } })).toMatchObject({ ok: false });
    expect(await admin.functions.retryOutbox.invoke({ input: { dead: true } })).toMatchObject({ ok: true });
  });
});

test('events no handler wants are closed in one step, without delivery rows', async () => {
  const id = await newEvent(); // member.changed
  const h = { ...fake('only-requests'), kinds: ['request.submitted' as const] };
  await dispatchOutbox(await sqlApp(), [h], Date.now() + 60_000);
  expect(await eventState(id)).toBe('done');
  expect(h.calls).not.toContain(id);
  expect(await delivery(id, 'only-requests')).toBeUndefined();
});
