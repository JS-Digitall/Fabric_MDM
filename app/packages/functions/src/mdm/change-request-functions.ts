// Change request Functions (phase 3b, B-13/B-14/B-17): submit, edit and withdraw a proposal; approvers decide.
// A submit or edit runs every check of a direct save under the requester's rights, but writes only the request row.
import { randomUUID } from 'node:crypto';
import type sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type {
  BatchDecideResult, BatchSubmitResult, ChangeKind, ChangeRequestComment, ChangeRequestDetail, ChangeRequestSummary, MdmFunctionsSchema,
  MemberValue, ProposedChange, Result,
} from '@rayfin-app/shared';
import { getPool, type SqlContext } from '../db.js';
import { callerEmail } from './authz.js';
import { insertRequest, loadRequest, toSummary, updateRequestRow, type Proposal, type RequestRow } from './change-requests.js';
import {
  checkCreate, checkUpdate, context, editMember, fail, fe, inTx, ok, readRow, Refusal, scopeOf, statusChange, type Channel, type Ctx,
} from './member-core.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const KINDS = new Set<unknown>(['create', 'update', 'status']);

/** The direct-save checks without the member write; returns what the request stores. */
async function propose(tx: sql.Transaction, c: Ctx, kind: ChangeKind, code: unknown, baseVersion: unknown, given: ProposedChange): Promise<Proposal> {
  // Only the fields the requester gave; validated values are canonical (reference codes as stored). Replay re-adds defaults.
  const givenValues = (from: Record<string, unknown>) => Object.fromEntries(Object.keys(given.values ?? {}).map((k) => [k, from[k] as MemberValue]));
  if (kind === 'create') {
    const checked = await checkCreate(tx, c, { code, name: given.name, values: given.values }, true);
    return {
      kind, code: checked.code, proposed: { name: checked.name, values: givenValues(checked.values) },
      baseVersion: null, scope: checked.rowScope, currentScope: null,
    };
  }
  if (!Number.isInteger(baseVersion)) throw new Refusal([fe('baseVersion', 'invalid', 'The member version this change is based on is required')]);
  const checked = kind === 'status'
    ? await checkUpdate(tx, c, String(code), baseVersion as number, {}, statusChange(given.status), true)
    : await checkUpdate(tx, c, String(code), baseVersion as number, given.values ?? {}, editMember(given), true);
  const proposed: ProposedChange = kind === 'status' ? { status: checked.next.status } : {
    ...(given.name !== undefined && { name: checked.next.name }),
    ...(given.values !== undefined && { values: givenValues(checked.next.values) }),
  };
  return {
    kind, code: checked.stored.code, proposed, baseVersion: checked.stored.version,
    scope: checked.rowScope, currentScope: scopeOf(c.meta, checked.stored.values),
  };
}

/** Check and insert in one transaction; UPDLOCK in checkUpdate plus UX_ChangeRequest_open make racing submits deterministic. */
async function submitOne(
  c: Ctx, kind: ChangeKind, code: unknown, baseVersion: unknown, given: ProposedChange, channel: Channel, batchId: string | null,
): Promise<Result<ChangeRequestSummary>> {
  return inTx(c.db, async (tx) => {
    const p = await propose(tx, c, kind, code, baseVersion, given);
    try {
      return ok(toSummary(await insertRequest(tx, c.meta, p, c.caller.email, channel, batchId), p.baseVersion));
    } catch (e) {
      const n = (e as { number?: number }).number;
      if (n !== 2601 && n !== 2627) throw e;
      throw new Refusal([kind === 'create'
        ? fe('code', 'duplicate', 'A member with this code is already requested')
        : fe(null, 'pending', 'A change is already pending for this member')]);
    }
  });
}

async function submitContext(ctx: SqlContext, modelCode: string, entityCode: string): Promise<Ctx | Result<never>> {
  const c = await context(ctx, modelCode, entityCode, 'submit');
  return c.meta.editMode === 'approval' ? c : fail([fe(null, 'invalid', 'This entity saves directly')]);
}

const forbidden = (id: unknown) => new Error(`Forbidden: change request ${String(id)}`);

/**
 * The caller's own pending request at `expectedRevision`, locked in `tx`. Anything else the caller may not touch
 * gets the same answer as a missing id; only a wrong revision is told apart.
 */
async function ownPending(tx: sql.Transaction, c: Ctx, id: string, expectedRevision: unknown): Promise<RequestRow> {
  const row = await loadRequest(tx, id, true);
  if (!row || row.state !== 'pending' || row.requestedBy !== c.caller.email) throw forbidden(id);
  if (row.revision !== expectedRevision) throw new Refusal([fe(null, 'conflict', 'This request changed; reload it')]);
  return row;
}

/** Context for the caller's own request; refuses before loading the entity when the id is not theirs. */
async function requesterContext(ctx: SqlContext, id: unknown): Promise<{ c: Ctx; id: string }> {
  const head = await loadRequest(await getPool(ctx), id, false);
  if (!head || head.requestedBy !== callerEmail(ctx)) throw forbidden(id);
  return { c: await context(ctx, head.modelCode, head.entityCode, 'submit'), id: String(head.id) };
}

async function liveVersion(tx: sql.Transaction, c: Ctx, code: string): Promise<number | null> {
  const raw = await readRow(() => tx.request(), c.meta, code, [{}]);
  return raw ? Number(raw.version) : null;
}

udf.func('submitChangeRequest', async (input: In<'submitChangeRequest'>, ctx: SqlContext): Promise<Result<ChangeRequestSummary>> => {
  const c = await submitContext(ctx, input.modelCode, input.entityCode);
  if ('ok' in c) return c;
  if (!KINDS.has(input.kind)) return fail([fe('kind', 'invalid', 'Use create, update or status')]);
  const { name, values, status } = input;
  return submitOne(c, input.kind, input.code, input.baseVersion, { name, values, status }, input.channel === 'ui' ? 'ui' : 'api', null);
}, []);

udf.func('submitChangeRequests', async (input: In<'submitChangeRequests'>, ctx: SqlContext): Promise<Result<BatchSubmitResult[]>> => {
  const rows = input.rows;
  if (!Array.isArray(rows) || rows.length > 500) return fail([fe('rows', 'invalid', 'At most 500 rows per save')]);
  // Checked before anything is written: a malformed row must not stop the batch halfway.
  if (!rows.every((r) => r !== null && typeof r === 'object' && typeof r.code === 'string')) return fail([fe('rows', 'invalid', 'Every row needs a code')]);
  const c = await submitContext(ctx, input.modelCode, input.entityCode);
  if ('ok' in c) return c;
  const batchId = randomUUID();
  const results: BatchSubmitResult[] = [];
  for (const row of rows) {
    const code = row.code;
    try {
      const r = await submitOne(c, 'update', code, row.expectedVersion, { name: row.name, values: row.values }, 'grid', batchId);
      results.push(r.ok ? { code, ok: true, request: r.value } : { code, ok: false, errors: r.errors });
    } catch (e) {
      // Missing and out-of-scope rows get the same answer: no existence oracle.
      if (e instanceof Error && e.message.startsWith('Forbidden:')) {
        results.push({ code, ok: false, errors: [fe(null, 'invalid', 'You cannot change this member')] });
        continue;
      }
      // Earlier rows are committed, so throwing would hide their results; report this row and go on.
      console.error(`submitChangeRequests ${c.meta.modelCode}.${c.meta.code}.${code}:`, e);
      results.push({ code, ok: false, errors: [fe(null, 'invalid', 'Could not be saved, try again')] });
    }
  }
  return ok(results);
}, []);

udf.func('updateChangeRequest', async (input: In<'updateChangeRequest'>, ctx: SqlContext): Promise<Result<ChangeRequestSummary>> => {
  const { c, id } = await requesterContext(ctx, input.id);
  return inTx(c.db, async (tx) => {
    const row = await ownPending(tx, c, id, input.expectedRevision);
    // Re-checked at the member's current version: that is how a stale request is brought up to date.
    const version = row.kind === 'create' ? 0 : await liveVersion(tx, c, row.memberCode);
    if (version === null) throw forbidden(id);
    const { name, values, status } = input;
    const p = await propose(tx, c, row.kind, row.memberCode, version, { name, values, status });
    return ok(toSummary(await updateRequestRow(tx, id, { proposal: p }), p.baseVersion));
  });
}, []);

udf.func('withdrawChangeRequest', async (input: In<'withdrawChangeRequest'>, ctx: SqlContext): Promise<Result<ChangeRequestSummary>> => {
  const { c, id } = await requesterContext(ctx, input.id);
  return inTx(c.db, async (tx) => {
    const row = await ownPending(tx, c, id, input.expectedRevision);
    const updated = await updateRequestRow(tx, id, { state: 'withdrawn', decidedBy: c.caller.email });
    return ok(toSummary(updated, await liveVersion(tx, c, row.memberCode)));
  });
}, []);

// Task 5 fills these in; registered now so the contract lists all nine.
const notImplemented = (...args: unknown[]): never => { throw new Error(`not implemented (${args.length} args)`); };

udf.func('decideChangeRequest', async (input: In<'decideChangeRequest'>, ctx: SqlContext): Promise<Result<ChangeRequestSummary>> =>
  notImplemented(input, ctx), []);

udf.func('decideChangeRequests', async (input: In<'decideChangeRequests'>, ctx: SqlContext): Promise<Result<BatchDecideResult[]>> =>
  notImplemented(input, ctx), []);

udf.func('listChangeRequests', async (input: In<'listChangeRequests'>, ctx: SqlContext): Promise<MdmFunctionsSchema['listChangeRequests']['output']> =>
  notImplemented(input, ctx), []);

udf.func('getChangeRequest', async (input: In<'getChangeRequest'>, ctx: SqlContext): Promise<ChangeRequestDetail | null> =>
  notImplemented(input, ctx), []);

udf.func('addChangeRequestComment', async (input: In<'addChangeRequestComment'>, ctx: SqlContext): Promise<Result<ChangeRequestComment>> =>
  notImplemented(input, ctx), []);
