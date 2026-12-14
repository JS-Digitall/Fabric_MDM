// E5 job runner: the outbox dispatcher. Each handler's delivery of an event is tracked on its own,
// so one failing handler never resends another's message. Delivery is at least once: handlers tolerate a repeat.
import sql from 'mssql';
import type { OutboxKind } from '@rayfin-app/shared';
import type { Channel } from './member-core.js';
import type { OutboxEvent } from './outbox.js';

export interface OutboxRow extends OutboxEvent { id: number; at: Date }
export interface OutboxHandler { name: string; handle(event: OutboxRow): Promise<void> }

/** Registered handlers; E5 ships none. E7 and E4b push theirs here at module load. */
export const handlers: OutboxHandler[] = [];
export const MAX_ATTEMPTS = 10;
const BATCH = 500;
const STEPS = [1, 5, 15, 60];

/** Minutes to wait after the n-th failed attempt (n >= 1): 1, 5, 15, 60, then 60. */
export function backoffMinutes(attempts: number): number {
  return STEPS[Math.min(attempts, STEPS.length) - 1];
}

interface EventRow {
  id: string; at: Date; kind: OutboxKind; modelCode: string; entityCode: string; memberCode: string | null;
  changeRequestId: string | null; version: number | null; actorEmail: string | null; channel: Channel | null;
}
interface DeliveryRow { handler: string; state: 'pending' | 'done' | 'dead'; attempts: number; nextAttemptAt: Date }

const toRow = (r: EventRow): OutboxRow => ({ ...r, id: Number(r.id), changeRequestId: r.changeRequestId === null ? null : String(r.changeRequestId) });

async function record(db: sql.ConnectionPool, id: number, handler: string, d: { state: string; attempts: number; waitMin: number | null; error: string | null }) {
  await db.request().input('id', sql.BigInt, id).input('h', sql.NVarChar(50), handler).input('s', sql.NVarChar(10), d.state)
    .input('a', sql.Int, d.attempts).input('w', sql.Int, d.waitMin).input('err', sql.NVarChar(1000), d.error?.slice(0, 1000) ?? null)
    .query(`MERGE mdm.OutboxDelivery AS t USING (SELECT @id AS eventId, @h AS handler) AS s ON t.eventId = s.eventId AND t.handler = s.handler
      WHEN MATCHED THEN UPDATE SET state = @s, attempts = @a, lastError = @err,
        nextAttemptAt = CASE WHEN @w IS NULL THEN t.nextAttemptAt ELSE DATEADD(minute, @w, SYSUTCDATETIME()) END,
        deliveredAt = CASE WHEN @s = 'done' THEN SYSUTCDATETIME() ELSE NULL END
      WHEN NOT MATCHED THEN INSERT (eventId, handler, state, attempts, lastError, nextAttemptAt, deliveredAt)
        VALUES (@id, @h, @s, @a, @err, DATEADD(minute, ISNULL(@w, 0), SYSUTCDATETIME()), CASE WHEN @s = 'done' THEN SYSUTCDATETIME() END);`);
}

/** Delivers one event to every handler that still owes it; returns the event's new state. */
async function deliver(db: sql.ConnectionPool, hs: OutboxHandler[], ev: OutboxRow): Promise<'pending' | 'done' | 'dead'> {
  const r = await db.request().input('id', sql.BigInt, ev.id)
    .query<DeliveryRow>('SELECT handler, state, attempts, nextAttemptAt FROM mdm.OutboxDelivery WHERE eventId = @id');
  const seen = new Map(r.recordset.map((d) => [d.handler, d]));
  const states: string[] = [];
  for (const h of hs) {
    const d = seen.get(h.name);
    if (d && (d.state !== 'pending' || d.nextAttemptAt.getTime() > Date.now())) {
      states.push(d.state);
      continue;
    }
    try {
      await h.handle(ev);
      await record(db, ev.id, h.name, { state: 'done', attempts: (d?.attempts ?? 0) + 1, waitMin: null, error: null });
      states.push('done');
    } catch (e) {
      const attempts = (d?.attempts ?? 0) + 1;
      const state = attempts >= MAX_ATTEMPTS ? 'dead' : 'pending';
      await record(db, ev.id, h.name, { state, attempts, waitMin: backoffMinutes(attempts), error: e instanceof Error ? e.message : String(e) });
      states.push(state);
    }
  }
  const next = states.includes('dead') ? 'dead' : states.every((s) => s === 'done') ? 'done' : 'pending';
  if (next !== 'pending') await db.request().input('id', sql.BigInt, ev.id).input('s', sql.NVarChar(10), next).query('UPDATE mdm.Outbox SET state = @s WHERE id = @id');
  return next;
}

/** Processes pending events in id order, batches of 500, until none are left or `deadline` (epoch ms) passes. */
export async function dispatchOutbox(
  db: sql.ConnectionPool, hs: OutboxHandler[], deadline: number,
): Promise<{ done: number; failed: number; dead: number; complete: boolean }> {
  const out = { done: 0, failed: 0, dead: 0, complete: false };
  let after = 0;
  for (;;) {
    if (Date.now() >= deadline) return out;
    const r = await db.request().input('after', sql.BigInt, after).input('b', sql.Int, BATCH)
      .query<EventRow>(`SELECT TOP (@b) id, at, kind, modelCode, entityCode, memberCode, changeRequestId, version, actorEmail, channel
        FROM mdm.Outbox WHERE state = 'pending' AND id > @after ORDER BY id`);
    if (!r.recordset.length) return { ...out, complete: true };
    for (const raw of r.recordset) {
      if (Date.now() >= deadline) return out;
      const ev = toRow(raw);
      const s = await deliver(db, hs, ev);
      if (s === 'done') out.done += 1;
      else if (s === 'dead') out.dead += 1;
      else out.failed += 1;
      after = ev.id;
    }
  }
}

/** Moves dead deliveries (of one event, or all) back to pending with attempts 0, and their events back to pending. */
export async function retryDead(db: sql.ConnectionPool, target: { id: number } | { all: true }): Promise<number> {
  const id = 'id' in target ? target.id : null;
  const r = await db.request().input('id', sql.BigInt, id).query<{ n: number }>(`SET XACT_ABORT ON;
    BEGIN TRAN;
    UPDATE mdm.OutboxDelivery SET state = 'pending', attempts = 0, nextAttemptAt = SYSUTCDATETIME(), lastError = NULL
      WHERE state = 'dead' AND (@id IS NULL OR eventId = @id);
    DECLARE @n int = @@ROWCOUNT;
    UPDATE mdm.Outbox SET state = 'pending' WHERE state = 'dead' AND (@id IS NULL OR id = @id);
    COMMIT;
    SELECT @n AS n;`);
  return r.recordset[0].n;
}
