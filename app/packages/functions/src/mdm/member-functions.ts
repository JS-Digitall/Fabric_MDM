// Member Functions (B-04..07, B-16): query, read, create, update, lifecycle, history.
// Every direct write runs the check and write steps of member-core in one transaction.
// Approval entities take no direct writes: those go through change requests.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type {
  BatchRowResult, HistoryEntry, MdmFunctionsSchema, MemberRow, MemberStatus, MemberValue, Result,
} from '@rayfin-app/shared';
import type { SqlContext } from '../db.js';
import { bindParams, buildSelect, cursorFor, SYSTEM_FIELDS } from '../query.js';
import { readableIn, requireScope } from './authz.js';
import {
  assertOpen, channelOf, checkCreate, checkUpdate, context, editMember, fail, fe, inTx, insertMember, maskMember, memberFields, ok, readRow, scopeOf,
  statusChange, toMember, withPending, writeUpdate, type Change, type Channel, type Ctx,
} from './member-core.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();

/**
 * Write context for a direct save. Read access is checked first, so a requestor on an approval entity is told to submit;
 * a caller without access to the entity gets Forbidden and learns nothing about it.
 */
async function writeContext(ctx: SqlContext, modelCode: string, entityCode: string): Promise<Ctx | Result<never>> {
  const c = await context(ctx, modelCode, entityCode, 'read');
  if (c.meta.editMode === 'approval') return fail([fe(null, 'approvalRequired', 'This entity needs approval; submit a change request')]);
  return { ...c, scope: requireScope(c.caller, c.meta.modelCode, c.meta.code, 'write', c.meta.scopeAttrs) };
}

/** One member's direct update in its own transaction. Throws `Forbidden:` when the row is missing or out of scope. */
async function directUpdate(c: Ctx, code: string, expectedVersion: number, channel: Channel, given: Record<string, unknown>, change: Change): Promise<Result<MemberRow>> {
  return inTx(c.db, async (tx) => {
    const open = await assertOpen(tx, c.meta.modelCode, c.caller);
    const checked = await checkUpdate(tx, c, code, expectedVersion, given, change, true);
    return ok(maskMember(c.meta, c.policy, await writeUpdate(tx, open, c.meta, checked, expectedVersion, c.caller.email, channel, null)));
  });
}

/** updateMember and setMemberStatus: guarded by expectedVersion and by the scope of the stored row. */
async function applyUpdate(
  ctx: SqlContext, key: { modelCode: string; entityCode: string; code: string }, expectedVersion: number, channel: unknown,
  given: Record<string, unknown>, change: Change,
): Promise<Result<MemberRow>> {
  const c = await writeContext(ctx, key.modelCode, key.entityCode);
  if ('ok' in c) return c;
  return directUpdate(c, String(key.code), expectedVersion, channelOf(channel), given, change);
}

udf.func('queryMembers', async (input: In<'queryMembers'>, ctx: SqlContext): Promise<{ rows: MemberRow[]; nextCursor: string | null; total?: number }> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'read');
  const { db, meta, scope, policy } = c;
  const req = { search: input.search, filters: input.filters ?? [], orderBy: input.orderBy ?? [], pageSize: input.pageSize, after: input.after };
  // A filter or sort on a field hidden in any read group would leak values by elimination.
  const fields = memberFields(meta);
  const filterable = fields.filter((f) => SYSTEM_FIELDS.some((s) => s.code === f.code) || f.code === 'validationStatus' || policy.readEverywhere.has(f.code));
  const q = buildSelect(meta.modelCode, meta.code, fields, req, scope, filterable);
  const rows = (await bindParams(db.request(), q.params).query(q.text)).recordset as Record<string, unknown>[];
  const last = rows.at(-1);
  const total = q.count ? Number((await bindParams(db.request(), q.params).query(q.count)).recordset[0].total) : undefined;
  return {
    rows: await withPending(c, rows.map((r) => maskMember(meta, policy, toMember(meta, r)))),
    nextCursor: last && rows.length === q.params.top.value ? cursorFor(last, req.orderBy) : null,
    ...(total === undefined ? {} : { total }),
  };
}, []);

udf.func('getMember', async (input: In<'getMember'>, ctx: SqlContext): Promise<MemberRow | null> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'read');
  const raw = await readRow(() => c.db.request(), c.meta, String(input.code), c.scope);
  return raw ? (await withPending(c, [maskMember(c.meta, c.policy, toMember(c.meta, raw))]))[0] : null;
}, []);

udf.func('getMemberHistory', async (input: In<'getMemberHistory'>, ctx: SqlContext): Promise<HistoryEntry[]> => {
  const { db, meta, scope, policy } = await context(ctx, input.modelCode, input.entityCode, 'read');
  const current = await readRow(() => db.request(), meta, String(input.code), scope);
  if (!current) return [];
  // Judged by the member's current row scope, so access to old values follows access to the member today.
  const readable = readableIn(policy, scopeOf(meta, toMember(meta, current).values));
  const masked = meta.attributes.map((a) => a.code).filter((c) => !readable.has(c));
  const r = await db.request().input('m', sql.NVarChar(64), meta.modelCode).input('e', sql.NVarChar(64), meta.code)
    .input('c', sql.NVarChar(100), input.code)
    .query(`SELECT h.version, h.status, h.name, h.[values], h.changedBy, h.changedAt, h.channel, h.changeRequestId, h.restoredFrom, cr.decidedBy AS approvedBy
            FROM mdm.MemberHistory h LEFT JOIN mdm.ChangeRequest cr ON cr.id = h.changeRequestId
            WHERE h.modelCode = @m AND h.entityCode = @e AND h.memberCode = @c ORDER BY h.version DESC`);
  type Row = {
    version: number; status: MemberStatus; name: string | null; values: string; changedBy: string; changedAt: Date; channel: HistoryEntry['channel'];
    changeRequestId: string | null; approvedBy: string | null; restoredFrom: number | null;
  };
  return r.recordset.map((h: Row) => ({
    version: h.version, status: h.status, name: h.name,
    values: Object.fromEntries(Object.entries(JSON.parse(h.values) as Record<string, MemberValue>).filter(([k]) => readable.has(k))),
    changedBy: h.changedBy, changedAt: h.changedAt.toISOString(), channel: h.channel, masked,
    changeRequestId: h.changeRequestId === null ? null : String(h.changeRequestId), approvedBy: h.approvedBy,
    restoredFrom: h.restoredFrom,
  }));
}, []);

udf.func('createMember', async (input: In<'createMember'>, ctx: SqlContext): Promise<Result<MemberRow>> => {
  const c = await writeContext(ctx, input.modelCode, input.entityCode);
  if ('ok' in c) return c;
  return inTx(c.db, async (tx) => {
    const open = await assertOpen(tx, c.meta.modelCode, c.caller);
    const checked = await checkCreate(tx, c, { code: input.code, name: input.name, values: input.values }, true);
    return ok(maskMember(c.meta, c.policy, await insertMember(tx, open, c.meta, checked, c.caller.email, channelOf(input.channel), null)));
  });
}, []);

udf.func('updateMember', async (input: In<'updateMember'>, ctx: SqlContext): Promise<Result<MemberRow>> =>
  applyUpdate(ctx, input, input.expectedVersion, input.channel, input.values ?? {}, editMember(input)), []);

udf.func('updateMembers', async (input: In<'updateMembers'>, ctx: SqlContext): Promise<Result<BatchRowResult[]>> => {
  const rows = input.rows;
  if (!Array.isArray(rows) || rows.length > 500) return fail([fe('rows', 'invalid', 'At most 500 rows per save')]);
  // Checked before anything is written: a malformed row must not stop the batch halfway.
  if (!rows.every((r) => r !== null && typeof r === 'object' && typeof r.code === 'string')) return fail([fe('rows', 'invalid', 'Every row needs a code')]);
  const c = await writeContext(ctx, input.modelCode, input.entityCode);
  if ('ok' in c) return c;
  const results: BatchRowResult[] = [];
  for (const row of rows) {
    const code = row.code;
    try {
      const r = await directUpdate(c, code, row.expectedVersion, input.channel === 'grid' ? 'grid' : 'api', row.values ?? {}, editMember(row));
      results.push(r.ok ? { code, ok: true, member: r.value } : { code, ok: false, errors: r.errors });
    } catch (e) {
      // Missing and out-of-scope rows get the same answer: no existence oracle.
      if (e instanceof Error && e.message.startsWith('Forbidden:')) {
        results.push({ code, ok: false, errors: [fe(null, 'invalid', 'You cannot change this member')] });
        continue;
      }
      // Earlier rows are committed, so throwing would hide their results; report this row and go on.
      console.error(`updateMembers ${c.meta.modelCode}.${c.meta.code}.${code}:`, e);
      results.push({ code, ok: false, errors: [fe(null, 'invalid', 'Could not be saved, try again')] });
    }
  }
  return ok(results);
}, []);

udf.func('setMemberStatus', async (input: In<'setMemberStatus'>, ctx: SqlContext): Promise<Result<MemberRow>> =>
  applyUpdate(ctx, input, input.expectedVersion, input.channel, {}, statusChange(input.status)), []);
