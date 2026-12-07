// Member Functions (B-04..07, B-16): query, read, create, update, lifecycle, history.
// Every write: role+scope check → validation → references → new-row scope → versioned UPDATE
// guarded by the stored row's scope → history snapshot, all in one transaction.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type {
  BatchRowInput, BatchRowResult, FieldError, HistoryEntry, MdmFunctionsSchema, MemberRow, MemberStatus, MemberValue, Result, ScopeAttrs,
} from '@rayfin-app/shared';
import { getPool, loadCaller, type SqlContext } from '../db.js';
import {
  bindParams, buildSelect, cursorFor, ident, ParamBag, schemaIdent, scopePredicate, selectList, SYSTEM_FIELDS,
  type FieldDef, type ScopeGroup,
} from '../query.js';
import {
  bestAccess, callerEmail, fieldPolicy, inScope, readableIn, requireScope, writableIn, type FieldPolicy,
} from './authz.js';
import { loadEntity, loadRules, toField, type EntityMeta } from './catalog.js';
import { TRANSITIONS, validateValues } from './validate.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];
type Channel = 'ui' | 'grid' | 'api';

const udf = new UserDataFunctions();
const NO_SCOPE: ScopeAttrs = [null, null, null];
const MEMBER_CODE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const STATUSES = new Set<MemberStatus>(['draft', 'active', 'inactive', 'blocked', 'retired']);
const CODE_FIELD = SYSTEM_FIELDS.find((f) => f.code === 'code')!;
const NAME_FIELD = SYSTEM_FIELDS.find((f) => f.code === 'name')!;
const STATUS_FIELD = SYSTEM_FIELDS.find((f) => f.code === 'status')!;
const INT_FIELD: FieldDef = { code: 'version', type: 'int', mandatory: true };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(errors: FieldError[]): Result<T> => ({ ok: false, errors });
const fe = (field: string | null, code: FieldError['code'], message: string): FieldError => ({ field, code, message });
const channelOf = (c: unknown): Channel => (c === 'ui' || c === 'grid' ? c : 'api');

/** Thrown inside a transaction to roll back and return field errors. */
class Refusal extends Error {
  constructor(readonly errors: FieldError[]) { super('refused'); }
}

async function context(ctx: SqlContext, model: string, entity: string, op: 'read' | 'write') {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerEmail(ctx));
  const meta = await loadEntity(db, String(model), String(entity));
  const scope = requireScope(caller, String(model), String(entity), op, meta?.scopeAttrs ?? NO_SCOPE);
  if (!meta) throw new Error(`Unknown entity ${model}.${entity}`);
  const policy = fieldPolicy(caller, meta, await loadRules(db, meta.modelCode, meta.code));
  return { db, caller, meta, scope, policy };
}

const table = (meta: EntityMeta) => `${schemaIdent(meta.modelCode)}.${ident(meta.code)}`;

function toValue(f: FieldDef, v: unknown): MemberValue {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
  }
  if (f.type === 'decimal') return String(v);
  return v as MemberValue;
}

function toMember(meta: EntityMeta, r: Record<string, unknown>): MemberRow {
  return {
    id: String(r.id), code: String(r.code), name: (r.name as string | null) ?? null, status: r.status as MemberStatus,
    version: Number(r.version), modifiedBy: (r.modifiedBy as string | null) ?? null,
    modifiedAt: r.modifiedAt instanceof Date ? r.modifiedAt.toISOString() : String(r.modifiedAt),
    values: Object.fromEntries(meta.attributes.map((a) => [a.code, toValue(toField(a), r[a.code])])),
    masked: [],
  };
}

/** The stored row, only if inside the caller's scope (out of scope == missing: no existence leak). */
async function readRow(rq: () => sql.Request, meta: EntityMeta, code: string, scope: ScopeGroup[], lock = false): Promise<Record<string, unknown> | null> {
  const bag = new ParamBag();
  const where = [`[code] = ${bag.add(CODE_FIELD, code)}`];
  const sp = scopePredicate(scope, bag);
  if (sp) where.push(sp);
  const r = await bindParams(rq(), bag.params)
    .query(`SELECT ${selectList(meta.fields)} FROM ${table(meta)}${lock ? ' WITH (UPDLOCK, HOLDLOCK)' : ''} WHERE ${where.join(' AND ')}`);
  return (r.recordset[0] as Record<string, unknown> | undefined) ?? null;
}

/**
 * Each non-null reference must point at an existing, non-retired member. Matching follows the
 * database collation (case-insensitive), so `values` is rewritten to the target's stored code.
 */
async function referenceErrors(tx: sql.Transaction, meta: EntityMeta, values: Record<string, unknown>): Promise<FieldError[]> {
  const errors: FieldError[] = [];
  for (const a of meta.attributes) {
    const v = values[a.code];
    if (a.dataType !== 'reference' || v === null || v === undefined || !a.reference) continue;
    const r = await tx.request().input('c', sql.NVarChar(100), v)
      .query<{ code: string; status: string }>(`SELECT code, status FROM ${schemaIdent(a.reference.modelCode)}.${ident(a.reference.entityCode)} WHERE code = @c`);
    const status = r.recordset[0]?.status;
    if (status) values[a.code] = r.recordset[0].code;
    if (!status) errors.push(fe(a.code, 'reference', `No ${a.reference.entityCode} with code ${String(v)}`));
    else if (status === 'retired') errors.push(fe(a.code, 'reference', `${a.reference.entityCode} ${String(v)} is retired`));
  }
  return errors;
}

/** scope1..3 for a row, taken from the entity's scope attributes. */
function scopeOf(meta: EntityMeta, values: Record<string, unknown>): (string | null)[] {
  return meta.scopeAttrs.map((attr) => (attr === null ? null : ((values[attr] as string | null | undefined) ?? null)));
}

/** Drops attribute values the caller can't read on this row (judged by the row's own scope) and lists them in `masked`. */
export function maskMember(meta: EntityMeta, policy: FieldPolicy, row: MemberRow): MemberRow {
  const readable = readableIn(policy, scopeOf(meta, row.values));
  return {
    ...row,
    values: Object.fromEntries(Object.entries(row.values).filter(([k]) => readable.has(k))),
    masked: meta.attributes.map((a) => a.code).filter((c) => !readable.has(c)),
  };
}

/** A given attribute must be writable on every one of `rowScopes` (new row and, for updates, stored row). */
function forbiddenErrors(meta: EntityMeta, policy: FieldPolicy, given: Record<string, unknown>, ...rowScopes: (string | null)[][]): FieldError[] {
  const writable = rowScopes.map((s) => writableIn(policy, s));
  return meta.attributes.filter((a) => Object.hasOwn(given, a.code) && !writable.every((w) => w.has(a.code)))
    .map((a) => fe(a.code, 'forbiddenField', `${a.name} can't be changed with your access`));
}

function scopeError(meta: EntityMeta): FieldError {
  return fe(meta.scopeAttrs.find((a) => a !== null) ?? null, 'invalid', 'This value is outside your scope');
}

async function writeHistory(tx: sql.Transaction, meta: EntityMeta, row: MemberRow, by: string, channel: Channel): Promise<void> {
  await tx.request()
    .input('m', sql.NVarChar(64), meta.modelCode).input('e', sql.NVarChar(64), meta.code).input('c', sql.NVarChar(100), row.code)
    .input('v', sql.Int, row.version).input('s', sql.NVarChar(20), row.status).input('n', sql.NVarChar(200), row.name)
    .input('vals', sql.NVarChar(sql.MAX), JSON.stringify(row.values)).input('by', sql.NVarChar(254), by).input('ch', sql.NVarChar(10), channel)
    .query(`INSERT INTO mdm.MemberHistory (modelCode, entityCode, memberCode, version, status, name, [values], changedBy, channel)
            VALUES (@m, @e, @c, @v, @s, @n, @vals, @by, @ch)`);
}

async function inTx<T>(db: sql.ConnectionPool, fn: (tx: sql.Transaction) => Promise<Result<T>>): Promise<Result<T>> {
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    const r = await fn(tx);
    await tx.commit();
    return r;
  } catch (e) {
    await tx.rollback();
    if (e instanceof Refusal) return fail(e.errors);
    throw e;
  }
}

const notSupported = (meta: EntityMeta): FieldError[] =>
  meta.editMode === 'approval' ? [fe(null, 'notSupported', 'Approval workflow arrives in a later release')] : [];

type Change = (stored: MemberRow, meta: EntityMeta) => { values: Record<string, unknown>; name: string | null; status: MemberStatus } | FieldError[];

/**
 * Shared update path: guarded by expectedVersion and by the scope of the stored row.
 * `change` returns the new attribute values, name and status from the stored row.
 */
async function applyUpdate(
  ctx: SqlContext, key: { modelCode: string; entityCode: string; code: string }, expectedVersion: number, channel: unknown,
  given: Record<string, unknown>, change: Change,
): Promise<Result<MemberRow>> {
  const c = await context(ctx, key.modelCode, key.entityCode, 'write');
  const blocked = notSupported(c.meta);
  if (blocked.length) return fail(blocked);
  return updateOne(c, String(key.code), expectedVersion, channelOf(channel), given, change);
}

/** One member's update in its own transaction. Throws `Forbidden:` when the row is missing or out of scope. */
async function updateOne(
  { db, caller, meta, scope, policy }: Awaited<ReturnType<typeof context>>, code: string, expectedVersion: number, channel: Channel,
  given: Record<string, unknown>, change: Change,
): Promise<Result<MemberRow>> {
  return inTx(db, async (tx) => {
    const raw = await readRow(() => tx.request(), meta, code, scope, true);
    if (!raw) throw new Error(`Forbidden: write on ${meta.modelCode}.${meta.code}.${code}`);
    const stored = toMember(meta, raw);
    if (stored.version !== expectedVersion) throw new Refusal([fe(null, 'conflict', 'Someone else changed this member')]);
    const next = change(stored, meta);
    if (Array.isArray(next)) throw new Refusal(next);
    // Before reference checks: they only see changed values, so their answer would reveal a hidden stored value.
    const hidden = forbiddenErrors(meta, policy, given, scopeOf(meta, stored.values));
    if (hidden.length) throw new Refusal(hidden);
    // Only changed references are checked: an existing link to a since-retired member doesn't block other edits.
    const changed = Object.fromEntries(Object.entries(next.values).filter(([k, val]) => val !== stored.values[k]));
    const refErrors = await referenceErrors(tx, meta, changed);
    if (refErrors.length) throw new Refusal(refErrors);
    Object.assign(next.values, changed); // canonical reference codes
    const rowScope = scopeOf(meta, next.values);
    if (!inScope(scope, rowScope)) throw new Refusal([scopeError(meta)]);
    const forbidden = forbiddenErrors(meta, policy, given, rowScope);
    if (forbidden.length) throw new Refusal(forbidden);
    const bag = new ParamBag();
    const sets = [
      ...meta.attributes.filter((a) => Object.hasOwn(next.values, a.code)).map((a) => `${ident(a.code)} = ${bag.add(toField(a), next.values[a.code])}`),
      `[name] = ${bag.add(NAME_FIELD, next.name)}`, `[status] = ${bag.add(STATUS_FIELD, next.status)}`,
      ...rowScope.map((s, i) => `[scope${i + 1}] = ${bag.add({ code: `scope${i + 1}`, type: 'text', length: 100, mandatory: false }, s)}`),
      `[version] = [version] + 1`, `[modifiedBy] = ${bag.add({ code: 'modifiedBy', type: 'text', length: 254, mandatory: false }, caller.email)}`,
      `[modifiedAt] = SYSUTCDATETIME()`,
    ];
    // Build the whole text first: bindParams binds only the parameters added so far.
    const text = `UPDATE ${table(meta)} SET ${sets.join(', ')} WHERE [code] = ${bag.add(CODE_FIELD, stored.code)} AND [version] = ${bag.add(INT_FIELD, expectedVersion)}`;
    const res = await bindParams(tx.request(), bag.params).query(text);
    if (!res.rowsAffected[0]) throw new Refusal([fe(null, 'conflict', 'Someone else changed this member')]);
    const row = toMember(meta, (await readRow(() => tx.request(), meta, stored.code, [{}]))!);
    await writeHistory(tx, meta, row, caller.email, channel);
    return ok(maskMember(meta, policy, row));
  });
}

udf.func('queryMembers', async (input: In<'queryMembers'>, ctx: SqlContext): Promise<{ rows: MemberRow[]; nextCursor: string | null }> => {
  const { db, meta, scope, policy } = await context(ctx, input.modelCode, input.entityCode, 'read');
  const req = { search: input.search, filters: input.filters ?? [], orderBy: input.orderBy ?? [], pageSize: input.pageSize, after: input.after };
  // A filter or sort on a field hidden in any read group would leak values by elimination.
  const filterable = meta.fields.filter((f) => SYSTEM_FIELDS.some((s) => s.code === f.code) || policy.readEverywhere.has(f.code));
  const q = buildSelect(meta.modelCode, meta.code, meta.fields, req, scope, filterable);
  const rows = (await bindParams(db.request(), q.params).query(q.text)).recordset as Record<string, unknown>[];
  const last = rows.at(-1);
  return {
    rows: rows.map((r) => maskMember(meta, policy, toMember(meta, r))),
    nextCursor: last && rows.length === q.params.top.value ? cursorFor(last, req.orderBy) : null,
  };
}, []);

udf.func('getMember', async (input: In<'getMember'>, ctx: SqlContext): Promise<MemberRow | null> => {
  const { db, meta, scope, policy } = await context(ctx, input.modelCode, input.entityCode, 'read');
  const raw = await readRow(() => db.request(), meta, String(input.code), scope);
  return raw ? maskMember(meta, policy, toMember(meta, raw)) : null;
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
    .query(`SELECT version, status, name, [values], changedBy, changedAt, channel FROM mdm.MemberHistory
            WHERE modelCode = @m AND entityCode = @e AND memberCode = @c ORDER BY version DESC`);
  return r.recordset.map((h: { version: number; status: MemberStatus; name: string | null; values: string; changedBy: string; changedAt: Date; channel: HistoryEntry['channel'] }) => ({
    version: h.version, status: h.status, name: h.name,
    values: Object.fromEntries(Object.entries(JSON.parse(h.values) as Record<string, MemberValue>).filter(([k]) => readable.has(k))),
    changedBy: h.changedBy, changedAt: h.changedAt.toISOString(), channel: h.channel, masked, changeRequestId: null, approvedBy: null,
  }));
}, []);

udf.func('createMember', async (input: In<'createMember'>, ctx: SqlContext): Promise<Result<MemberRow>> => {
  const { db, caller, meta, scope, policy } = await context(ctx, input.modelCode, input.entityCode, 'write');
  const errors = notSupported(meta);
  if (errors.length) return fail(errors);
  if (typeof input.code !== 'string' || !MEMBER_CODE.test(input.code)) errors.push(fe('code', 'invalid', 'Use letters, digits, _ . - (max 100), starting with a letter or digit'));
  if (input.name !== undefined && input.name !== null && (typeof input.name !== 'string' || input.name.length > 200)) errors.push(fe('name', 'tooLong', 'At most 200 characters'));
  const v = validateValues(meta, input.values ?? {}, 'create');
  if (!v.ok) {
    const name = new Map(meta.attributes.map((a) => [a.code, a.name]));
    // shortcut: "can't write" means in no group (row scope isn't known before validation); only the message differs.
    const unwritable = (e: FieldError) => e.code === 'required' && e.field !== null && bestAccess(policy, e.field) !== 'write'
      && !Object.hasOwn(input.values ?? {}, e.field);
    errors.push(...v.errors.map((e) => (unwritable(e)
      ? fe(e.field, 'required', `Only someone with access to ${name.get(e.field!)} can create this member`) : e)));
  }
  if (errors.length || !v.ok) return fail(errors);
  return inTx(db, async (tx) => {
    const refErrors = await referenceErrors(tx, meta, v.values);
    if (refErrors.length) throw new Refusal(refErrors);
    const rowScope = scopeOf(meta, v.values);
    if (!inScope(scope, rowScope)) throw new Refusal([scopeError(meta)]);
    const forbidden = forbiddenErrors(meta, policy, input.values ?? {}, rowScope);
    if (forbidden.length) throw new Refusal(forbidden);
    const bag = new ParamBag();
    const cols = ['[code]', '[name]', '[scope1]', '[scope2]', '[scope3]', '[modifiedBy]', ...meta.attributes.map((a) => ident(a.code))];
    const vals = [
      bag.add(CODE_FIELD, input.code), bag.add(NAME_FIELD, input.name?.trim() || null),
      ...rowScope.map((s, i) => bag.add({ code: `scope${i + 1}`, type: 'text', length: 100, mandatory: false }, s)),
      bag.add({ code: 'modifiedBy', type: 'text', length: 254, mandatory: false }, caller.email),
      ...meta.attributes.map((a) => bag.add(toField(a), v.values[a.code] ?? null)),
    ];
    try {
      await bindParams(tx.request(), bag.params).query(`INSERT INTO ${table(meta)} (${cols.join(', ')}) VALUES (${vals.join(', ')})`);
    } catch (e) {
      const n = (e as { number?: number }).number;
      if (n === 2627 || n === 2601) throw new Refusal([fe('code', 'duplicate', 'A member with this code already exists')]);
      throw e;
    }
    const row = toMember(meta, (await readRow(() => tx.request(), meta, input.code, [{}]))!);
    await writeHistory(tx, meta, row, caller.email, channelOf(input.channel));
    return ok(maskMember(meta, policy, row));
  });
}, []);

/** The edit of name and attribute values, shared by updateMember and updateMembers. */
const editMember = (input: Pick<BatchRowInput, 'name' | 'values'>): Change => (stored, meta) => {
  if (stored.status === 'retired') return [fe('status', 'transition', 'Retired members are read-only')];
  const v = validateValues(meta, input.values ?? {}, 'update');
  const errors = v.ok ? [] : [...v.errors];
  if (input.name !== undefined && input.name !== null && (typeof input.name !== 'string' || input.name.length > 200)) errors.push(fe('name', 'tooLong', 'At most 200 characters'));
  if (errors.length || !v.ok) return errors;
  return {
    values: { ...stored.values, ...v.values },
    name: input.name === undefined ? stored.name : input.name?.trim() || null,
    status: stored.status,
  };
};

udf.func('updateMember', async (input: In<'updateMember'>, ctx: SqlContext): Promise<Result<MemberRow>> =>
  applyUpdate(ctx, input, input.expectedVersion, input.channel, input.values ?? {}, editMember(input)), []);

udf.func('updateMembers', async (input: In<'updateMembers'>, ctx: SqlContext): Promise<Result<BatchRowResult[]>> => {
  const rows = input.rows;
  if (!Array.isArray(rows) || rows.length > 500) return fail([fe('rows', 'invalid', 'At most 500 rows per save')]);
  // Checked before anything is written: a malformed row must not stop the batch halfway.
  if (!rows.every((r) => r !== null && typeof r === 'object' && typeof r.code === 'string')) return fail([fe('rows', 'invalid', 'Every row needs a code')]);
  const c = await context(ctx, input.modelCode, input.entityCode, 'write');
  const blocked = notSupported(c.meta);
  if (blocked.length) return fail(blocked);
  const results: BatchRowResult[] = [];
  for (const row of rows) {
    const code = row.code;
    try {
      const r = await updateOne(c, code, row.expectedVersion, 'grid', row.values ?? {}, editMember(row));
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
  applyUpdate(ctx, input, input.expectedVersion, input.channel, {}, (stored) => {
    if (!STATUSES.has(input.status) || !TRANSITIONS[stored.status].includes(input.status)) {
      return [fe('status', 'transition', `Cannot change status from ${stored.status} to ${String(input.status)}`)];
    }
    return { values: { ...stored.values }, name: stored.name, status: input.status };
  }), []);
