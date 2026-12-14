// E5 outbox: one event per change, inserted in the change's own transaction, so a rollback leaves none.
// Keys only, never attribute values: handlers re-read what they need through the normal access checks.
import sql from 'mssql';
import type { OutboxKind } from '@rayfin-app/shared';
import type { Channel } from './member-core.js';

export interface OutboxEvent {
  kind: OutboxKind; modelCode: string; entityCode: string; memberCode?: string | null;
  changeRequestId?: string | null; version?: number | null; actorEmail: string | null; channel?: Channel | null;
}

// shortcut: invocationId is not threaded to emit and stays NULL; fill it once spike S1 shows ctx exposes it.
export async function emit(tx: sql.Transaction, e: OutboxEvent): Promise<void> {
  await tx.request().input('k', sql.NVarChar(30), e.kind).input('m', sql.NVarChar(64), e.modelCode).input('e', sql.NVarChar(64), e.entityCode)
    .input('c', sql.NVarChar(100), e.memberCode ?? null).input('cr', sql.UniqueIdentifier, e.changeRequestId ?? null)
    .input('v', sql.Int, e.version ?? null).input('a', sql.NVarChar(254), e.actorEmail).input('ch', sql.NVarChar(10), e.channel ?? null)
    .query(`INSERT INTO mdm.Outbox (kind, modelCode, entityCode, memberCode, changeRequestId, version, actorEmail, channel)
            VALUES (@k, @m, @e, @c, @cr, @v, @a, @ch)`);
}

/** Inserts one event for an existing change request, copying model, entity and member from mdm.ChangeRequest. */
/** `actionId` groups the events of one bulk action (a grid save, a decision call) so E7 sends one summary for them. */
export async function emitForRequest(
  tx: sql.Transaction, kind: OutboxKind, changeRequestId: string, actorEmail: string, actionId: string | null = null,
): Promise<void> {
  await tx.request().input('k', sql.NVarChar(30), kind).input('id', sql.UniqueIdentifier, changeRequestId).input('a', sql.NVarChar(254), actorEmail)
    .input('ac', sql.UniqueIdentifier, actionId)
    .query(`INSERT INTO mdm.Outbox (kind, modelCode, entityCode, memberCode, changeRequestId, actorEmail, channel, actionId)
            SELECT @k, modelCode, entityCode, memberCode, id, @a, channel, @ac FROM mdm.ChangeRequest WHERE id = @id`);
}
