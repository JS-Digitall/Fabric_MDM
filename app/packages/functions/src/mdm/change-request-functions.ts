// Change request Functions (phase 3b, B-13/B-14/B-17): submit, edit and withdraw a proposal; approvers decide.
// A submit or edit runs every check of a direct save under the requester's rights, but writes only the request row.
import { randomUUID } from 'node:crypto';
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type {
  BatchDecideResult, BatchSubmitResult, ChangeKind, ChangeRequestAttachment, ChangeRequestComment, ChangeRequestDetail, ChangeRequestSummary, FieldError,
  MdmFunctionsSchema, MemberValue, ProposedChange, Result, RollbackResult, ValidationIssue,
} from '@rayfin-app/shared';
import { getPool, loadCaller, type CallerRoles, type SqlContext } from '../db.js';
import { bindParams, ident, ParamBag, schemaIdent, scopePredicate, type FieldDef, type ScopeGroup } from '../query.js';
import { callerIdentity, fieldPolicy, inScope, readableIn, requireScope, scopeFor } from './authz.js';
import { loadEntity, loadRules } from './catalog.js';
import {
  addComment, canDecide, canonical, canSeeRequest, insertRequest, isRequester, loadRequest, mineSql, requestScope, toSummary, updateRequestRow, type Proposal, type RequestRow,
} from './change-requests.js';
import {
  assertOpen, checkCreate, checkUpdate, context, editMember, fail, fe, inTx, insertMember, loadSnapshot, maskMember, ok, readRow, Refusal, scopeOf, statusChange,
  toMember, writeUpdate, type Channel, type Checked, type Ctx, type Open,
} from './member-core.js';
import { patternMatcher, type Matcher } from './pattern.js';
import { refuse } from './refuse.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
const KINDS = new Set<unknown>(['create', 'update', 'status']);

/**
 * The direct-save checks without the member write; returns what the request stores, plus the rules' warnings and
 * (updates) the checked change, so import can tell a row the rules bring back to its stored values.
 */
export async function propose(
  tx: sql.Transaction, c: Ctx, kind: ChangeKind, code: unknown, baseVersion: unknown, given: ProposedChange,
): Promise<Proposal & { warnings: ValidationIssue[]; checked: Checked | null }> {
  // Only the fields the requester gave; validated values are canonical (reference codes as stored). Replay re-adds defaults.
  const givenValues = (from: Record<string, unknown>) => Object.fromEntries(Object.keys(given.values ?? {}).map((k) => [k, from[k] as MemberValue]));
  if (kind === 'create') {
    const checked = await checkCreate(tx, c, { code, name: given.name, values: given.values }, true);
    return {
      kind, code: checked.code, proposed: { name: checked.name, values: givenValues(checked.values) },
      baseVersion: null, scope: checked.rowScope, currentScope: null, warnings: checked.warnings, checked: null,
    };
  }
  if (kind === 'update' && given.name === undefined && !Object.keys(given.values ?? {}).length) {
    throw new Refusal([fe(null, 'invalid', 'Nothing to change')]);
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
    scope: checked.rowScope, currentScope: scopeOf(c.meta, checked.stored.values), warnings: checked.warnings ?? [], checked,
  };
}

/** Check and insert in one transaction; UPDLOCK in checkUpdate plus UX_ChangeRequest_open make racing submits deterministic. */
export async function submitOne(
  c: Ctx, kind: ChangeKind, code: unknown, baseVersion: unknown, given: ProposedChange, channel: Channel, batchId: string | null,
  restoredFrom: number | null = null,
): Promise<Result<ChangeRequestSummary>> {
  return inTx(c.db, async (tx) => {
    await assertOpen(tx, c.meta.modelCode, c.caller);
    const p = await propose(tx, c, kind, code, baseVersion, given);
    try {
      return ok(toSummary(await insertRequest(tx, c.meta, p, c.caller, channel, batchId, restoredFrom), p.baseVersion));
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

const forbidden = (id: unknown) => refuse(`Forbidden: change request ${String(id)}`);

/**
 * The caller's own pending request at `expectedRevision`, locked in `tx`. Anything else the caller may not touch
 * gets the same answer as a missing id; only a wrong revision is told apart.
 */
async function ownPending(tx: sql.Transaction, c: Ctx, id: string, expectedRevision: unknown): Promise<RequestRow> {
  const row = await loadRequest(tx, id, true);
  if (!row || row.state !== 'pending' || !isRequester(c.caller, row)) throw forbidden(id);
  if (row.revision !== expectedRevision) throw new Refusal([fe(null, 'conflict', 'This request changed; reload it')]);
  return row;
}

/** Context for the caller's own request; refuses before loading the entity when the id is not theirs. */
async function requesterContext(ctx: SqlContext, id: unknown): Promise<{ c: Ctx; id: string }> {
  const head = await loadRequest(await getPool(ctx), id, false);
  if (!head || !isRequester(callerIdentity(ctx), head)) throw forbidden(id);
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
      const r = await submitOne(c, 'update', code, row.expectedVersion, { name: row.name, values: row.values }, input.channel === 'grid' ? 'grid' : 'api', batchId);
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
    await assertOpen(tx, c.meta.modelCode, c.caller);
    const row = await ownPending(tx, c, id, input.expectedRevision);
    // Re-checked at the member's current version: that is how a stale request is brought up to date.
    const version = row.kind === 'create' ? 0 : await liveVersion(tx, c, row.memberCode);
    if (version === null) throw forbidden(id);
    const { name, values, status } = input;
    const p = await propose(tx, c, row.kind, row.memberCode, version, { name, values, status });
    return ok(toSummary(await updateRequestRow(tx, id, { proposal: p }, c.caller.email), p.baseVersion));
  });
}, []);

udf.func('withdrawChangeRequest', async (input: In<'withdrawChangeRequest'>, ctx: SqlContext): Promise<Result<ChangeRequestSummary>> => {
  const { c, id } = await requesterContext(ctx, input.id);
  return inTx(c.db, async (tx) => {
    const row = await ownPending(tx, c, id, input.expectedRevision);
    const updated = await updateRequestRow(tx, id, { state: 'withdrawn', decidedBy: c.caller.email }, c.caller.email);
    return ok(toSummary(updated, await liveVersion(tx, c, row.memberCode)));
  });
}, []);

const STALE = 'The member changed since this request was made';
const changedSinceListed = () => new Refusal([fe(null, 'conflict', 'This request changed; reload it')]);

/** A request with its entity and the caller, or null when the caller can't see it (missing, malformed and invisible ids alike). */
async function visibleRequest(ctx: SqlContext, id: unknown) {
  const db = await getPool(ctx);
  const row = await loadRequest(db, id, false);
  if (!row) return null;
  const caller = await loadCaller(db, callerIdentity(ctx));
  const meta = await loadEntity(db, row.modelCode, row.entityCode);
  return meta && canSeeRequest(caller, meta, requestScope(row)) ? { db, caller, meta, row } : null;
}

/** Trimmed text of 1..4000 characters, or the field error. */
function textOf(field: string, raw: unknown): string | FieldError {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (!t) return fe(field, 'required', 'Write a comment');
  return t.length > 4000 ? fe(field, 'tooLong', 'At most 4000 characters') : t;
}

/** Replays the stored proposal with the data checks only; writes as the requester, linked to the request. */
async function apply(tx: sql.Transaction, open: Open, c: Ctx, row: RequestRow): Promise<number> {
  const p = JSON.parse(row.proposed) as ProposedChange;
  const id = String(row.id);
  if (row.kind === 'create') {
    const checked = await checkCreate(tx, c, { code: row.memberCode, name: p.name, values: p.values }, false);
    if (!inScope(c.scope, checked.rowScope)) throw forbidden(id);
    return (await insertMember(tx, open, c.meta, checked, row.requestedBy, row.channel, id)).version;
  }
  const base = row.baseVersion as number;
  let checked;
  try {
    checked = await checkUpdate(tx, c, row.memberCode, base, {}, row.kind === 'status' ? statusChange(p.status) : editMember(p), false);
  } catch (e) {
    if (e instanceof Refusal && e.errors.some((x) => x.code === 'conflict')) throw new Refusal([fe(null, 'conflict', STALE)]);
    // Live row outside the approve scope: the same answer as any request the caller can't decide.
    if (e instanceof Error && e.message.startsWith('Forbidden:')) throw forbidden(id);
    throw e;
  }
  if (!inScope(c.scope, checked.rowScope)) throw forbidden(id);
  return (await writeUpdate(tx, open, c.meta, checked, base, row.requestedBy, row.channel, id, row.restoredFrom)).version;
}

/** One decision in its own transaction. Anything the caller may not decide gets the answer of a missing id. */
async function decideOne(
  ctx: SqlContext, id: unknown, expectedRevision: unknown, decision: unknown, comment: unknown, actionId: string, matches?: Matcher,
): Promise<Result<ChangeRequestSummary>> {
  if (decision !== 'approve' && decision !== 'reject') return fail([fe('decision', 'invalid', 'Use approve or reject')]);
  const note = comment === undefined || comment === null || (decision === 'approve' && typeof comment === 'string' && !comment.trim())
    ? null : textOf('comment', comment);
  if (decision === 'reject' && note === null) return fail([fe('comment', 'required', 'Say why the request is rejected')]);
  if (note !== null && typeof note !== 'string') return fail([note]);
  const v = await visibleRequest(ctx, id);
  if (!v || !canDecide(v.caller, v.meta, requestScope(v.row))) throw forbidden(id);
  const c: Ctx = { ...(await context(ctx, v.meta.modelCode, v.meta.code, 'approve')), matches };
  const key = String(v.row.id);
  return inTx(c.db, async (tx) => {
    // Only approving writes member data; a reject stays allowed while the model is locked.
    const open = decision === 'approve' ? await assertOpen(tx, c.meta.modelCode, c.caller) : null;
    const row = await loadRequest(tx, key, true);
    // Re-checked on the locked row: the requester may have moved it since.
    if (!row || !canDecide(c.caller, c.meta, requestScope(row))) throw forbidden(id);
    if (row.state !== 'pending' || row.revision !== expectedRevision) throw changedSinceListed();
    const version = open ? await apply(tx, open, c, row) : await liveVersion(tx, c, row.memberCode);
    const updated = await updateRequestRow(tx, key, { state: decision === 'approve' ? 'approved' : 'rejected', decidedBy: c.caller.email }, c.caller.email, actionId);
    if (note !== null) await addComment(tx, key, c.caller.email, note, actionId);
    return ok(toSummary(updated, version));
  });
}

udf.func('decideChangeRequest', async (input: In<'decideChangeRequest'>, ctx: SqlContext): Promise<Result<ChangeRequestSummary>> =>
  decideOne(ctx, input.id, input.expectedRevision, input.decision, input.comment, randomUUID()), []);

udf.func('decideChangeRequests', async (input: In<'decideChangeRequests'>, ctx: SqlContext): Promise<Result<BatchDecideResult[]>> => {
  const items = input.items;
  if (!Array.isArray(items) || items.length > 500) return fail([fe('items', 'invalid', 'At most 500 requests per decision')]);
  if (!items.every((x) => x !== null && typeof x === 'object' && typeof x.id === 'string')) return fail([fe('items', 'invalid', 'Every item needs an id')]);
  const results: BatchDecideResult[] = [];
  const actionId = randomUUID();
  const matches = patternMatcher(); // each item loads its entity anew; the time limit is per call
  for (const { id, expectedRevision } of items) {
    try {
      const r = await decideOne(ctx, id, expectedRevision, input.decision, input.comment, actionId, matches);
      results.push(r.ok ? { id, ok: true, request: r.value } : { id, ok: false, errors: r.errors });
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Forbidden:')) {
        results.push({ id, ok: false, errors: [fe(null, 'invalid', 'You cannot change this member')] });
        continue;
      }
      // Earlier items are committed, so throwing would hide their results; report this one and go on.
      console.error(`decideChangeRequests ${id}:`, e);
      results.push({ id, ok: false, errors: [fe(null, 'invalid', 'Could not be saved, try again')] });
    }
  }
  return ok(results);
}, []);

/**
 * Restores a member's name and attribute values from an older version, as a new change through the normal edit path:
 * applied directly (write scope), or as an update request on approval entities (submit scope). Only differing fields are sent.
 */
udf.func('rollbackMember', async (input: In<'rollbackMember'>, ctx: SqlContext): Promise<Result<RollbackResult>> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'read');
  const { meta } = c;
  const code = String(input.code);
  const { toVersion, expectedVersion } = input;
  const raw = await readRow(() => c.db.request(), meta, code, c.scope);
  const snap = raw && Number.isInteger(toVersion) ? await loadSnapshot(() => c.db.request(), meta, code, toVersion) : null;
  // Missing member, out of scope, unknown or not-older version: one answer, no existence oracle.
  if (!raw || !snap || toVersion >= Number(raw.version)) throw refuse(`Forbidden: rollback on ${meta.modelCode}.${meta.code}.${code}`);
  const live = toMember(meta, raw);
  // Checked before the diff, so the diff is taken against the version checkUpdate will lock.
  if (live.version !== expectedVersion) return fail([fe(null, 'conflict', 'Someone else changed this member')]);
  const values = Object.fromEntries(meta.attributes
    .filter((a) => Object.hasOwn(snap.values, a.code) && canonical(a.dataType, snap.values[a.code]) !== canonical(a.dataType, live.values[a.code]))
    .map((a) => [a.code, snap.values[a.code] as MemberValue]));
  const given: ProposedChange = { ...(snap.name !== live.name && { name: snap.name }), ...(Object.keys(values).length > 0 && { values }) };
  if (!Object.keys(given).length) return fail([fe(null, 'invalid', 'Nothing to change')]);
  if (meta.editMode === 'approval') {
    const s = { ...c, scope: requireScope(c.caller, meta.modelCode, meta.code, 'submit', meta.scopeAttrs) };
    const r = await submitOne(s, 'update', code, expectedVersion, given, 'rollback', null, toVersion);
    return r.ok ? ok({ request: r.value }) : r;
  }
  const w = { ...c, scope: requireScope(c.caller, meta.modelCode, meta.code, 'write', meta.scopeAttrs) };
  return inTx(c.db, async (tx) => {
    const open = await assertOpen(tx, meta.modelCode, c.caller);
    const checked = await checkUpdate(tx, w, code, expectedVersion, values, editMember(given), true);
    const row = await writeUpdate(tx, open, meta, checked, expectedVersion, c.caller.email, 'rollback', null, toVersion);
    return ok({ applied: maskMember(meta, c.policy, row) });
  });
}, []);

const NAME: FieldDef = { code: 'key', type: 'text', length: 254, mandatory: true };
const ID: FieldDef = { code: 'id', type: 'uuid', mandatory: true };
const AT: FieldDef = { code: 'at', type: 'date', mandatory: true };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATES = new Set<unknown>(['pending', 'approved', 'rejected', 'withdrawn']);

/** Pending requests of others in the caller's approve scope: both stored scopes covered, per entity (a create has no current scope). */
async function toDecidePredicate(db: sql.ConnectionPool, caller: CallerRoles, bag: ParamBag): Promise<string> {
  const r = await db.request().input('me', sql.NVarChar(254), caller.email).input('meId', sql.NVarChar(128), caller.userId).query<{ modelCode: string; entityCode: string } & Record<`scopeAttr${1 | 2 | 3}`, string | null>>(
    `SELECT DISTINCT cr.modelCode, cr.entityCode, e.scopeAttr1, e.scopeAttr2, e.scopeAttr3
       FROM mdm.ChangeRequest cr JOIN mdm.Model mo ON mo.code = cr.modelCode JOIN mdm.Entity e ON e.modelId = mo.id AND e.code = cr.entityCode
      WHERE cr.state = 'pending' AND NOT ${mineSql('@meId', '@me', 'cr.')}`);
  const parts: string[] = [];
  for (const e of r.recordset) {
    const groups = scopeFor(caller, e.modelCode, e.entityCode, 'approve', [e.scopeAttr1, e.scopeAttr2, e.scopeAttr3]);
    if (!groups) continue;
    const proposed = scopePredicate(groups, bag) ?? '1 = 1';
    // The same groups on currentScope1..3.
    const current = scopePredicate(groups.map((g) => Object.fromEntries(Object.entries(g).map(([k, x]) => [`current${k[0].toUpperCase()}${k.slice(1)}`, x]))) as ScopeGroup[], bag) ?? '1 = 1';
    parts.push(`([modelCode] = ${bag.add(NAME, e.modelCode)} AND [entityCode] = ${bag.add(NAME, e.entityCode)} AND ${proposed} AND ([kind] = 'create' OR ${current}))`);
  }
  return parts.length ? `(${parts.join(' OR ')})` : '1 = 0';
}

/** The members' current versions for the requests on a page; one query per entity. */
async function liveVersions(db: sql.ConnectionPool, rows: RequestRow[]): Promise<Map<string, number>> {
  const live = new Map<string, number>();
  const byEntity = new Map<string, RequestRow[]>();
  for (const r of rows.filter((x) => x.state === 'pending' && x.baseVersion !== null)) {
    const k = `${r.modelCode}.${r.entityCode}`.toLowerCase();
    byEntity.set(k, [...(byEntity.get(k) ?? []), r]);
  }
  for (const group of byEntity.values()) {
    const { modelCode, entityCode } = group[0];
    const bag = new ParamBag();
    const text = `SELECT [code], [version] FROM ${schemaIdent(modelCode)}.${ident(entityCode)} WHERE [code] IN (${group.map((r) => bag.add(NAME, r.memberCode)).join(', ')})`;
    for (const m of (await bindParams(db.request(), bag.params).query<{ code: string; version: number }>(text)).recordset) {
      live.set(`${modelCode}.${entityCode}.${m.code}`.toLowerCase(), m.version);
    }
  }
  return live;
}

udf.func('listChangeRequests', async (input: In<'listChangeRequests'>, ctx: SqlContext): Promise<MdmFunctionsSchema['listChangeRequests']['output']> => {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  const bag = new ParamBag();
  if (input.view !== 'toDecide' && input.view !== 'mine') throw refuse('Invalid view');
  const mine = mineSql(bag.add(NAME, caller.userId), bag.add(NAME, caller.email));
  const where = input.view === 'toDecide'
    ? [`[state] = 'pending'`, `NOT ${mine}`, await toDecidePredicate(db, caller, bag)]
    : [mine];
  if (input.state !== undefined) where.push(STATES.has(input.state) ? `[state] = ${bag.add(NAME, input.state)}` : '1 = 0');
  if (input.modelCode !== undefined) where.push(`[modelCode] = ${bag.add(NAME, String(input.modelCode))}`);
  if (input.entityCode !== undefined) where.push(`[entityCode] = ${bag.add(NAME, String(input.entityCode))}`);
  if (input.batchId !== undefined) where.push(typeof input.batchId === 'string' && GUID.test(input.batchId) ? `[batchId] = ${bag.add(ID, input.batchId)}` : '1 = 0');
  const filters = where.join(' AND ');
  const total = (await bindParams(db.request(), bag.params).query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.ChangeRequest WHERE ${filters}`)).recordset[0].n;
  if (input.after !== undefined) {
    let at: unknown, after: unknown;
    try { [at, after] = JSON.parse(Buffer.from(String(input.after), 'base64').toString('utf8')) as unknown[]; } catch { /* checked below */ }
    if (typeof at !== 'string' || Number.isNaN(Date.parse(at)) || typeof after !== 'string' || !GUID.test(after)) throw refuse('Invalid cursor');
    where.push(`([requestedAt] < ${bag.add(AT, new Date(at))} OR ([requestedAt] = ${bag.add(AT, new Date(at))} AND [id] > ${bag.add(ID, after)}))`);
  }
  const size = Number.isInteger(input.pageSize) && input.pageSize! > 0 ? Math.min(input.pageSize!, 200) : 50;
  const text = `SELECT TOP (${size + 1}) * FROM mdm.ChangeRequest WHERE ${where.join(' AND ')} ORDER BY [requestedAt] DESC, [id]`;
  const page = (await bindParams(db.request(), bag.params).query<RequestRow>(text)).recordset;
  const more = page.length > size;
  const rows = page.slice(0, size);
  const live = await liveVersions(db, rows);
  const last = rows.at(-1);
  return {
    rows: rows.map((r) => toSummary(r, live.get(`${r.modelCode}.${r.entityCode}.${r.memberCode}`.toLowerCase()) ?? null)),
    nextCursor: more && last ? Buffer.from(JSON.stringify([last.requestedAt.toISOString(), String(last.id)])).toString('base64') : null,
    total,
  };
}, []);

udf.func('getChangeRequest', async (input: In<'getChangeRequest'>, ctx: SqlContext): Promise<ChangeRequestDetail | null> => {
  const v = await visibleRequest(ctx, input?.id);
  if (!v) return null;
  const { db, caller, meta, row } = v;
  const p = JSON.parse(row.proposed) as ProposedChange;
  // The live member only within the viewer's read scope: it may have moved away since the request was made.
  const readScope = scopeFor(caller, meta.modelCode, meta.code, 'read', meta.scopeAttrs) ?? [];
  const raw = row.kind === 'create' ? null : await readRow(() => db.request(), meta, row.memberCode, readScope);
  const current = raw ? toMember(meta, raw) : null;
  const pending = row.state === 'pending';
  const proposed = {
    name: p.name !== undefined ? p.name ?? null : current?.name ?? null,
    status: p.status ?? current?.status ?? 'draft',
    values: { ...current?.values, ...p.values },
  };
  // Against the live row only while pending; a decided request shows what it proposed.
  const changedFields = current === null || !pending
    ? [...(p.name !== undefined ? ['name'] : []), ...(p.status !== undefined ? ['status'] : []), ...Object.keys(p.values ?? {})]
    : [
      ...(proposed.name !== current.name ? ['name'] : []), ...(proposed.status !== current.status ? ['status'] : []),
      ...meta.attributes.map((a) => a.code).filter((k) => Object.hasOwn(p.values ?? {}, k) && proposed.values[k] !== current.values[k]),
    ];
  // A field is shown only if the viewer may read it where the member is, where it would go, and where it is now.
  // Without read access on the entity the policy reads nothing, so every attribute is masked.
  const policy = fieldPolicy(caller, meta, await loadRules(db, meta.modelCode, meta.code));
  const { scope, currentScope } = requestScope(row);
  const scopes = [scope, ...(currentScope ? [currentScope] : []), ...(current ? [scopeOf(meta, current.values)] : [])];
  const readable = scopes.map((s) => readableIn(policy, s)).reduce((a, b) => new Set([...a].filter((k) => b.has(k))));
  const masked = meta.attributes.map((a) => a.code).filter((k) => !readable.has(k));
  const keep = (values: Record<string, MemberValue>) => Object.fromEntries(Object.entries(values).filter(([k]) => readable.has(k)));
  const files = await db.request().input('id', sql.UniqueIdentifier, String(row.id))
    .query<AttachmentRow>(`SELECT ${ATTACHMENT_COLUMNS} FROM mdm.ChangeRequestAttachment WHERE changeRequestId = @id ORDER BY uploadedAt, id`);
  const comments = await db.request().input('id', sql.UniqueIdentifier, String(row.id))
    .query<{ id: string; author: string; createdAt: Date; body: string }>(
      'SELECT id, author, createdAt, body FROM mdm.ChangeRequestComment WHERE changeRequestId = @id ORDER BY createdAt, id');
  return {
    ...toSummary(row, current?.version ?? null),
    current: current && { ...current, values: keep(current.values), masked },
    proposed: { ...proposed, values: keep(proposed.values), masked },
    changedFields,
    comments: comments.recordset.map((c) => ({ id: String(c.id), author: c.author, createdAt: c.createdAt.toISOString(), body: c.body })),
    attachments: files.recordset.map(toAttachment),
    canDecide: pending && canDecide(caller, meta, requestScope(row)),
    // Edit and withdraw run under the requester's submit scope; without it they would end in Forbidden.
    canEdit: pending && isRequester(caller, row) && scopeFor(caller, meta.modelCode, meta.code, 'submit', meta.scopeAttrs) !== null,
  };
}, []);

udf.func('addChangeRequestComment', async (input: In<'addChangeRequestComment'>, ctx: SqlContext): Promise<Result<ChangeRequestComment>> => {
  const v = await visibleRequest(ctx, input.id);
  if (!v) throw forbidden(input.id);
  const key = String(v.row.id);
  return inTx(v.db, async (tx) => {
    const row = await loadRequest(tx, key, true);
    if (!row || !canSeeRequest(v.caller, v.meta, requestScope(row))) throw forbidden(input.id);
    if (row.state !== 'pending') throw new Refusal([fe(null, 'invalid', 'This request is closed')]);
    const body = textOf('body', input.body);
    if (typeof body !== 'string') throw new Refusal([body]);
    return ok(await addComment(tx, key, v.caller.email, body));
  });
}, []);

// ---- E8 attachments (B-17) ----

const MAX_FILE = 2 * 1024 * 1024; // the Function request limit is 4 MB, and base64 adds a third
const MAX_FILES = 5;
const ATTACHMENT_COLUMNS = 'CAST(id AS nvarchar(36)) AS id, fileName, contentType, size, uploadedBy, uploadedAt';
interface AttachmentRow { id: string; fileName: string; contentType: string; size: number; uploadedBy: string; uploadedAt: Date }
const toAttachment = (a: AttachmentRow): ChangeRequestAttachment => ({
  id: a.id.toLowerCase(), fileName: a.fileName, contentType: a.contentType, size: a.size, uploadedBy: a.uploadedBy, uploadedAt: a.uploadedAt.toISOString(),
});
udf.func('addChangeRequestAttachment', async (input: In<'addChangeRequestAttachment'>, ctx: SqlContext): Promise<Result<ChangeRequestAttachment>> => {
  const v = await visibleRequest(ctx, input.id);
  if (!v) throw forbidden(input.id);
  const fileName = typeof input.fileName === 'string' ? input.fileName.trim() : '';
  if (!fileName || fileName.length > 255) return fail([fe('fileName', 'invalid', 'A file name of 1 to 255 characters')]);
  const contentType = typeof input.contentType === 'string' && input.contentType.length <= 100 && input.contentType ? input.contentType : 'application/octet-stream';
  const raw = typeof input.content === 'string' ? input.content : '';
  if (!raw || raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) return fail([fe('content', 'invalid', 'The file is empty or not base64')]);
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.length > MAX_FILE) return fail([fe('content', 'tooLong', 'At most 2 MB per file')]);
  const key = String(v.row.id);
  return inTx(v.db, async (tx) => {
    const row = await loadRequest(tx, key, true);
    if (!row || !canSeeRequest(v.caller, v.meta, requestScope(row))) throw forbidden(input.id);
    if (row.state !== 'pending') return fail([fe(null, 'invalid', 'This request is closed')]);
    const n = await tx.request().input('id', sql.UniqueIdentifier, key)
      .query<{ n: number }>('SELECT COUNT(*) AS n FROM mdm.ChangeRequestAttachment WHERE changeRequestId = @id');
    if (n.recordset[0].n >= MAX_FILES) return fail([fe(null, 'invalid', 'At most {MAX_FILES} files per request', { MAX_FILES })]);
    const r = await tx.request().input('id', sql.UniqueIdentifier, key).input('f', sql.NVarChar(255), fileName).input('t', sql.NVarChar(100), contentType)
      .input('s', sql.Int, bytes.length).input('c', sql.VarBinary(sql.MAX), bytes).input('by', sql.NVarChar(254), v.caller.email)
      .query<AttachmentRow>(`INSERT INTO mdm.ChangeRequestAttachment (changeRequestId, fileName, contentType, size, content, uploadedBy)
        OUTPUT CAST(inserted.id AS nvarchar(36)) AS id, inserted.fileName, inserted.contentType, inserted.size, inserted.uploadedBy, inserted.uploadedAt
        VALUES (@id, @f, @t, @s, @c, @by)`);
    return ok(toAttachment(r.recordset[0]));
  });
}, []);

udf.func('getChangeRequestAttachment', async (input: In<'getChangeRequestAttachment'>, ctx: SqlContext): Promise<{ fileName: string; contentType: string; content: string } | null> => {
  if (typeof input.attachmentId !== 'string' || !GUID.test(input.attachmentId)) return null;
  const v = await visibleRequest(ctx, input.id);
  if (!v) return null;
  const r = await v.db.request().input('id', sql.UniqueIdentifier, String(v.row.id)).input('a', sql.UniqueIdentifier, input.attachmentId)
    .query<{ fileName: string; contentType: string; content: Buffer }>(
      'SELECT fileName, contentType, content FROM mdm.ChangeRequestAttachment WHERE id = @a AND changeRequestId = @id');
  const f = r.recordset[0];
  return f ? { fileName: f.fileName, contentType: f.contentType, content: f.content.toString('base64') } : null;
}, []);

udf.func('deleteChangeRequestAttachment', async (input: In<'deleteChangeRequestAttachment'>, ctx: SqlContext): Promise<Result<null>> => {
  const v = await visibleRequest(ctx, input.id);
  if (!v || typeof input.attachmentId !== 'string' || !GUID.test(input.attachmentId)) throw forbidden(input.id);
  const key = String(v.row.id);
  return inTx(v.db, async (tx) => {
    const row = await loadRequest(tx, key, true);
    if (!row || !canSeeRequest(v.caller, v.meta, requestScope(row))) throw forbidden(input.id);
    const f = await tx.request().input('id', sql.UniqueIdentifier, key).input('a', sql.UniqueIdentifier, input.attachmentId)
      .query<{ uploadedBy: string }>('SELECT uploadedBy FROM mdm.ChangeRequestAttachment WHERE id = @a AND changeRequestId = @id');
    if (!f.recordset[0]) return fail([fe(null, 'invalid', 'No such file')]);
    if (row.state !== 'pending') return fail([fe(null, 'invalid', 'This request is closed')]);
    if (f.recordset[0].uploadedBy.toLowerCase() !== v.caller.email.toLowerCase()) return fail([fe(null, 'invalid', 'Only the person who attached a file removes it')]);
    await tx.request().input('a', sql.UniqueIdentifier, input.attachmentId).query('DELETE FROM mdm.ChangeRequestAttachment WHERE id = @a');
    return ok(null);
  });
}, []);
