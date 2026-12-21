// Member write core, shared by the direct write Functions and change requests.
// A write is a check step (lock + read within scope → version → change → business rules → field rules → references → new-row scope)
// followed by a write step (versioned UPDATE or INSERT → history snapshot), both in the caller's transaction.
import sql from 'mssql';
import type { FieldError, MemberRow, MemberStatus, MemberValue, Result, ScopeAttrs, ValidationIssue, ValidationStatus } from '@rayfin-app/shared';
import { getPool, loadCaller, type CallerRoles, type SqlContext } from '../db.js';
import { bindParams, ident, ParamBag, schemaIdent, scopePredicate, selectList, SYSTEM_FIELDS, type FieldDef, type ScopeGroup } from '../query.js';
import {
  adminReach, bestAccess, callerIdentity, canManage, fieldPolicy, inScope, readableIn, requireScope, writableIn, type AccessOp, type FieldPolicy,
} from './authz.js';
import { loadEntity, loadRules, toField, type EntityMeta } from './catalog.js';
import { canSeeRequest, isRequester } from './change-requests.js';
import { memberCodeError, TRANSITIONS, validateValues } from './validate.js';
import { emit } from './outbox.js';
import { evaluateRules, issuesJson, maskIssues, statusOf, type RuleRow } from './rules.js';
import { refuse } from './refuse.js';
import { fe } from './errors.js';
export { fe };

export type Channel = 'ui' | 'grid' | 'import' | 'api' | 'rollback';

const NO_SCOPE: ScopeAttrs = [null, null, null];
const STATUSES = new Set<MemberStatus>(['draft', 'active', 'inactive', 'blocked', 'retired']);
const CODE_FIELD = SYSTEM_FIELDS.find((f) => f.code === 'code')!;
const NAME_FIELD = SYSTEM_FIELDS.find((f) => f.code === 'name')!;
const STATUS_FIELD = SYSTEM_FIELDS.find((f) => f.code === 'status')!;
const INT_FIELD: FieldDef = { code: 'version', type: 'int', mandatory: true };
const scopeField = (i: number): FieldDef => ({ code: `scope${i + 1}`, type: 'text', length: 100, mandatory: false });
const BY_FIELD: FieldDef = { code: 'modifiedBy', type: 'text', length: 254, mandatory: false };
const VSTATUS_FIELD: FieldDef = { code: 'validationStatus', type: 'text', length: 20, mandatory: true };
const VISSUES_FIELD: FieldDef = { code: 'validationIssues', type: 'text', length: 4000, mandatory: false };
/** Columns read for a member: the entity's fields plus the stored rule outcome. */
export const memberFields = (meta: EntityMeta): FieldDef[] => [...meta.fields, VSTATUS_FIELD, VISSUES_FIELD];

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = <T>(errors: FieldError[]): Result<T> => ({ ok: false, errors });
export const channelOf = (c: unknown): Channel => (c === 'ui' || c === 'grid' ? c : 'api');

/** Thrown inside a transaction to roll back and return field errors. */
export class Refusal extends Error {
  constructor(readonly errors: FieldError[]) { super('refused'); }
}

declare const OPEN: unique symbol;
/** Proof that `assertOpen` ran in this transaction; `insertMember` and `writeUpdate` require it. */
export type Open = { readonly [OPEN]: true };

/**
 * First statement of every member-write transaction: a shared lock on the model row held to the end (lock order: model row,
 * then member rows), so lockModel's update waits for open writes while writers don't block each other.
 * FORCESEEK keeps the lock on this model's row only; a scan under HOLDLOCK would lock every model.
 * Refuses everyone but model administrators while the model is locked.
 */
export async function assertOpen(tx: sql.Transaction, modelCode: string, caller: CallerRoles): Promise<Open> {
  const r = await tx.request().input('m', sql.NVarChar(64), modelCode).query<{ code: string; lockedBy: string | null; lockedAt: Date | null }>(
    'SELECT code, lockedBy, lockedAt FROM mdm.Model WITH (HOLDLOCK, FORCESEEK) WHERE code = @m');
  const row = r.recordset[0];
  if (row?.lockedBy && row.lockedAt && !canManage(adminReach(caller), row.code, null)) {
    throw new Refusal([fe(null, 'locked', 'Model {model} is locked by {by} since {at}', { model: row.code, by: row.lockedBy, at: row.lockedAt.toISOString() })]);
  }
  return {} as Open;
}

export async function context(ctx: SqlContext, model: string, entity: string, op: AccessOp) {
  const db = await getPool(ctx);
  const caller = await loadCaller(db, callerIdentity(ctx));
  const meta = await loadEntity(db, String(model), String(entity));
  const scope = requireScope(caller, String(model), String(entity), op, meta?.scopeAttrs ?? NO_SCOPE);
  if (!meta) throw refuse(`Unknown entity ${model}.${entity}`);
  const policy = fieldPolicy(caller, meta, await loadRules(db, meta.modelCode, meta.code));
  return { db, caller, meta, scope, policy };
}
export type Ctx = Awaited<ReturnType<typeof context>>;

export const table = (meta: EntityMeta) => `${schemaIdent(meta.modelCode)}.${ident(meta.code)}`;

function toValue(f: FieldDef, v: unknown): MemberValue {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
  }
  if (f.type === 'decimal') return String(v);
  return v as MemberValue;
}

/** Stored issues; a `{ truncated: n }` marker becomes an issue saying how many more there are. */
function parseIssues(json: unknown): ValidationIssue[] {
  if (typeof json !== 'string') return [];
  return (JSON.parse(json) as (ValidationIssue | { truncated: number })[]).map((i) => ('truncated' in i
    ? { ruleId: null, ruleName: null, field: null, template: '{n} more issues', params: { n: String(i.truncated) } } : i));
}

export function toMember(meta: EntityMeta, r: Record<string, unknown>): MemberRow {
  return {
    id: String(r.id), code: String(r.code), name: (r.name as string | null) ?? null, status: r.status as MemberStatus,
    version: Number(r.version), modifiedBy: (r.modifiedBy as string | null) ?? null,
    modifiedAt: r.modifiedAt instanceof Date ? r.modifiedAt.toISOString() : String(r.modifiedAt),
    values: Object.fromEntries(meta.attributes.map((a) => [a.code, toValue(toField(a), r[a.code])])),
    masked: [],
    validationStatus: (r.validationStatus as ValidationStatus | undefined) ?? 'notValidated',
    validationIssues: parseIssues(r.validationIssues),
  };
}

/** The stored row, only if inside the caller's scope (out of scope == missing: no existence leak). */
export async function readRow(rq: () => sql.Request, meta: EntityMeta, code: string, scope: ScopeGroup[], lock = false): Promise<Record<string, unknown> | null> {
  const bag = new ParamBag();
  const where = [`[code] = ${bag.add(CODE_FIELD, code)}`];
  const sp = scopePredicate(scope, bag);
  if (sp) where.push(sp);
  const r = await bindParams(rq(), bag.params)
    .query(`SELECT ${selectList(memberFields(meta))} FROM ${table(meta)}${lock ? ' WITH (UPDLOCK, HOLDLOCK)' : ''} WHERE ${where.join(' AND ')}`);
  return (r.recordset[0] as Record<string, unknown> | undefined) ?? null;
}

/**
 * Each non-null reference must point at an existing, non-retired member. Matching follows the
 * database collation (case-insensitive), so `values` is rewritten to the target's stored code.
 */
export async function referenceErrors(tx: sql.Transaction, meta: EntityMeta, values: Record<string, unknown>): Promise<FieldError[]> {
  const errors: FieldError[] = [];
  for (const a of meta.attributes) {
    const v = values[a.code];
    if (a.dataType !== 'reference' || v === null || v === undefined || !a.reference) continue;
    const r = await tx.request().input('c', sql.NVarChar(100), v)
      .query<{ code: string; status: string }>(`SELECT code, status FROM ${schemaIdent(a.reference.modelCode)}.${ident(a.reference.entityCode)} WHERE code = @c`);
    const status = r.recordset[0]?.status;
    if (status) values[a.code] = r.recordset[0].code;
    if (!status) errors.push(fe(a.code, 'reference', 'No {entityCode} with code {p}', { entityCode: a.reference.entityCode, p: String(v) }));
    else if (status === 'retired') errors.push(fe(a.code, 'reference', '{entityCode} {p} is retired', { entityCode: a.reference.entityCode, p: String(v) }));
  }
  return errors;
}

/** scope1..3 for a row, taken from the entity's scope attributes. */
export function scopeOf(meta: EntityMeta, values: Record<string, unknown>): (string | null)[] {
  return meta.scopeAttrs.map((attr) => (attr === null ? null : ((values[attr] as string | null | undefined) ?? null)));
}

/** Drops attribute values the caller can't read on this row (judged by the row's own scope), lists them in `masked`, and masks issues on them. */
export function maskMember(meta: EntityMeta, policy: FieldPolicy, row: MemberRow): MemberRow {
  const readable = readableIn(policy, scopeOf(meta, row.values));
  return {
    ...row,
    values: Object.fromEntries(Object.entries(row.values).filter(([k]) => readable.has(k))),
    masked: meta.attributes.map((a) => a.code).filter((c) => !readable.has(c)),
    validationIssues: maskIssues(row.validationIssues, canRead(readable)),
  };
}

const canRead = (readable: Set<string>) => (field: string) => field === 'code' || field === 'name' || readable.has(field);
/** Issues as the caller may see them on a row with `rowScope`. */
export const shownIssues = (policy: FieldPolicy, issues: ValidationIssue[], rowScope: (string | null)[]) => maskIssues(issues, canRead(readableIn(policy, rowScope)));

/**
 * Runs the entity's business rules on the full next row: returns the row as the rules leave it and the warnings,
 * or throws Refusal with the errors (masked where the caller can't read the field on `rowScope`).
 */
const hiddenRuleError = () => fe(null, 'rule', "A rule refused this change on a field you can't see");

function runRules(c: Ctx, row: RuleRow, rowScope: (string | null)[]): { row: RuleRow; warnings: ValidationIssue[] } {
  const r = evaluateRules(c.meta.rules, row, c.meta.attributes, 'save');
  if (r.errors.length) {
    const readable = canRead(readableIn(c.policy, rowScope));
    throw new Refusal(r.errors.map((i) => (i.field !== null && readable(i.field) ? fe(i.field, 'rule', i.template, i.params) : hiddenRuleError())));
  }
  return { row: r.row, warnings: r.warnings };
}

/** Reference errors name the value, so one on a field the caller didn't send (a rule set it) or can't read is masked. */
async function checkedReferences(tx: sql.Transaction, c: Ctx, values: Record<string, unknown>, given: Record<string, unknown>, rowScope: (string | null)[]): Promise<void> {
  const errors = await referenceErrors(tx, c.meta, values);
  if (!errors.length) return;
  const readable = canRead(readableIn(c.policy, rowScope));
  // Shown only for a readable value the caller typed and no rule replaced; anything else could echo a hidden value.
  const typed = (f: string) => Object.hasOwn(given, f) && String(given[f]).trim() === String(values[f]).trim();
  throw new Refusal(errors.map((e) => (e.field !== null && typed(e.field) && readable(e.field) ? e : hiddenRuleError())));
}

/** A given attribute must be writable on every one of `rowScopes` (new row and, for updates, stored row). */
export function forbiddenErrors(meta: EntityMeta, policy: FieldPolicy, given: Record<string, unknown>, ...rowScopes: (string | null)[][]): FieldError[] {
  const writable = rowScopes.map((s) => writableIn(policy, s));
  return meta.attributes.filter((a) => Object.hasOwn(given, a.code) && !writable.every((w) => w.has(a.code)))
    .map((a) => fe(a.code, 'forbiddenField', `{name} can't be changed with your access`, { name: a.name }));
}

export function scopeError(meta: EntityMeta): FieldError {
  return fe(meta.scopeAttrs.find((a) => a !== null) ?? null, 'invalid', 'This value is outside your scope');
}

export async function writeHistory(
  tx: sql.Transaction, meta: EntityMeta, row: MemberRow, by: string, channel: Channel, changeRequestId: string | null,
  restoredFrom: number | null = null,
): Promise<void> {
  await tx.request()
    .input('m', sql.NVarChar(64), meta.modelCode).input('e', sql.NVarChar(64), meta.code).input('c', sql.NVarChar(100), row.code)
    .input('v', sql.Int, row.version).input('s', sql.NVarChar(20), row.status).input('n', sql.NVarChar(200), row.name)
    .input('vals', sql.NVarChar(sql.MAX), JSON.stringify(row.values)).input('by', sql.NVarChar(254), by).input('ch', sql.NVarChar(10), channel)
    .input('cr', sql.UniqueIdentifier, changeRequestId).input('rf', sql.Int, restoredFrom)
    .query(`INSERT INTO mdm.MemberHistory (modelCode, entityCode, memberCode, version, status, name, [values], changedBy, channel, changeRequestId, restoredFrom)
            VALUES (@m, @e, @c, @v, @s, @n, @vals, @by, @ch, @cr, @rf)`);
  await emit(tx, {
    kind: 'member.changed', modelCode: meta.modelCode, entityCode: meta.code, memberCode: row.code,
    changeRequestId, version: row.version, actorEmail: by, channel,
  });
}

/** A member's name and attribute values at `version`, from its history snapshot; null when there is none. */
export async function loadSnapshot(
  rq: () => sql.Request, meta: EntityMeta, code: string, version: number,
): Promise<{ name: string | null; values: Record<string, unknown> } | null> {
  const r = await rq().input('m', sql.NVarChar(64), meta.modelCode).input('e', sql.NVarChar(64), meta.code).input('c', sql.NVarChar(100), code)
    .input('v', sql.Int, version)
    .query<{ name: string | null; values: string }>(`SELECT name, [values] FROM mdm.MemberHistory
            WHERE modelCode = @m AND entityCode = @e AND memberCode = @c AND version = @v`);
  const h = r.recordset[0];
  return h ? { name: h.name, values: JSON.parse(h.values) as Record<string, unknown> } : null;
}

/** SQL Server chose this transaction as the deadlock victim (error 1205): safe to retry. */
export const isDeadlock = (e: unknown): boolean => {
  const x = e as { number?: number; originalError?: { info?: { number?: number } } } | null;
  return x?.number === 1205 || x?.originalError?.info?.number === 1205;
};

/** Roll back, but never let a failed rollback (the server already aborted the transaction) hide the cause. */
export async function rollbackQuietly(tx: sql.Transaction): Promise<void> {
  try { await tx.rollback(); } catch { /* already rolled back by the server */ }
}

export const RETRY = (): FieldError[] => [fe(null, 'invalid', 'Could not be saved, try again')];

export async function inTx<T>(db: sql.ConnectionPool, fn: (tx: sql.Transaction) => Promise<Result<T>>): Promise<Result<T>> {
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    const r = await fn(tx);
    await tx.commit();
    return r;
  } catch (e) {
    await rollbackQuietly(tx);
    if (e instanceof Refusal) return fail(e.errors);
    if (isDeadlock(e)) return fail(RETRY());
    throw e;
  }
}

export interface Next { values: Record<string, unknown>; name: string | null; status: MemberStatus }
/** `statusOnly`: rules don't run and the stored validation outcome is kept. */
export type Change = ((stored: MemberRow, meta: EntityMeta) => Next | FieldError[]) & { statusOnly?: true };
/** `warnings` null: keep the stored validation outcome (status-only change). */
export interface Checked { stored: MemberRow; next: Next; rowScope: (string | null)[]; warnings: ValidationIssue[] | null }

/**
 * Locks and reads the row within `c.scope`, checks version, applies `change`, references, and — when `rights` —
 * field rules and scope of the new row. Throws Refusal, or `Forbidden:` when the row is missing or out of scope.
 */
export async function checkUpdate(
  tx: sql.Transaction, c: Ctx, code: string, expectedVersion: number, given: Record<string, unknown>, change: Change, rights: boolean,
): Promise<Checked> {
  const { meta, scope, policy } = c;
  const raw = await readRow(() => tx.request(), meta, code, scope, true);
  if (!raw) throw refuse(`Forbidden: write on ${meta.modelCode}.${meta.code}.${code}`);
  const stored = toMember(meta, raw);
  if (stored.version !== expectedVersion) throw new Refusal([fe(null, 'conflict', 'Someone else changed this member')]);
  const next = change(stored, meta);
  if (Array.isArray(next)) throw new Refusal(next);
  // Before reference checks: they only see changed values, so their answer would reveal a hidden stored value.
  const hidden = rights ? forbiddenErrors(meta, policy, given, scopeOf(meta, stored.values)) : [];
  if (hidden.length) throw new Refusal(hidden);
  let warnings: ValidationIssue[] | null = null;
  if (!change.statusOnly) {
    const r = runRules(c, { code: stored.code, name: next.name, values: next.values }, scopeOf(meta, stored.values));
    next.name = r.row.name;
    next.values = r.row.values;
    warnings = r.warnings;
  }
  // Only changed references are checked: an existing link to a since-retired member doesn't block other edits.
  const changed = Object.fromEntries(Object.entries(next.values).filter(([k, val]) => val !== stored.values[k]));
  await checkedReferences(tx, c, changed, given, scopeOf(meta, stored.values));
  Object.assign(next.values, changed); // canonical reference codes
  const rowScope = scopeOf(meta, next.values);
  if (rights) {
    if (!inScope(scope, rowScope)) throw new Refusal([scopeError(meta)]);
    const forbidden = forbiddenErrors(meta, policy, given, rowScope);
    if (forbidden.length) throw new Refusal(forbidden);
  }
  return { stored, next, rowScope, warnings };
}

/** Versioned UPDATE of a checked change plus its history snapshot. Returns the unmasked row. */
export async function writeUpdate(
  tx: sql.Transaction, _open: Open, meta: EntityMeta, { stored, next, rowScope, warnings }: Checked, expectedVersion: number, by: string, channel: Channel,
  changeRequestId: string | null, restoredFrom: number | null = null,
): Promise<MemberRow> {
  const bag = new ParamBag();
  const sets = [
    ...meta.attributes.filter((a) => Object.hasOwn(next.values, a.code)).map((a) => `${ident(a.code)} = ${bag.add(toField(a), next.values[a.code])}`),
    `[name] = ${bag.add(NAME_FIELD, next.name)}`, `[status] = ${bag.add(STATUS_FIELD, next.status)}`,
    ...rowScope.map((s, i) => `[scope${i + 1}] = ${bag.add(scopeField(i), s)}`),
    `[version] = [version] + 1`, `[modifiedBy] = ${bag.add(BY_FIELD, by)}`,
    `[modifiedAt] = SYSUTCDATETIME()`,
    ...(warnings ? [`[validationStatus] = ${bag.add(VSTATUS_FIELD, statusOf(warnings))}`, `[validationIssues] = ${bag.add(VISSUES_FIELD, issuesJson(warnings))}`] : []),
  ];
  // Build the whole text first: bindParams binds only the parameters added so far.
  const text = `UPDATE ${table(meta)} SET ${sets.join(', ')} WHERE [code] = ${bag.add(CODE_FIELD, stored.code)} AND [version] = ${bag.add(INT_FIELD, expectedVersion)}`;
  const res = await bindParams(tx.request(), bag.params).query(text);
  if (!res.rowsAffected[0]) throw new Refusal([fe(null, 'conflict', 'Someone else changed this member')]);
  const row = toMember(meta, (await readRow(() => tx.request(), meta, stored.code, [{}]))!);
  await writeHistory(tx, meta, row, by, channel, changeRequestId, restoredFrom);
  return row;
}

export interface CheckedCreate {
  code: string; name: string | null; values: Record<string, unknown>; rowScope: (string | null)[]; status: 'draft' | 'active'; warnings: ValidationIssue[];
}

/** Code/name/value validation and references; when `rights`, field rules and scope. Duplicate code (member exists) → Refusal duplicate. */
export async function checkCreate(
  tx: sql.Transaction, c: Ctx, input: { code: unknown; name?: unknown; values?: Record<string, unknown>; status?: 'draft' | 'active' }, rights: boolean,
): Promise<CheckedCreate> {
  const { meta, scope, policy } = c;
  const given = input.values ?? {};
  const errors: FieldError[] = [];
  const codeErr = memberCodeError(input.code);
  if (codeErr) errors.push(codeErr);
  if (input.name !== undefined && input.name !== null && (typeof input.name !== 'string' || input.name.length > 200)) errors.push(fe('name', 'tooLong', 'At most 200 characters'));
  const v = validateValues(meta, given, 'create');
  if (!v.ok) {
    const name = new Map(meta.attributes.map((a) => [a.code, a.name]));
    // shortcut: "can't write" means in no group (row scope isn't known before validation); only the message differs.
    const unwritable = (e: FieldError) => rights && e.code === 'required' && e.field !== null && bestAccess(policy, e.field) !== 'write'
      && !Object.hasOwn(given, e.field);
    errors.push(...v.errors.map((e) => (unwritable(e)
      ? fe(e.field, 'required', 'Only someone with access to {p} can create this member', { p: name.get(e.field!) }) : e)));
  }
  if (errors.length || !v.ok) throw new Refusal(errors);
  const code = input.code as string;
  const named = typeof input.name === 'string' ? input.name.trim() || null : null;
  const ruled = runRules(c, { code, name: named, values: v.values }, scopeOf(meta, v.values));
  const values = ruled.row.values;
  await checkedReferences(tx, c, values, given, scopeOf(meta, values));
  const rowScope = scopeOf(meta, values);
  if (rights) {
    if (!inScope(scope, rowScope)) throw new Refusal([scopeError(meta)]);
    const forbidden = forbiddenErrors(meta, policy, given, rowScope);
    if (forbidden.length) throw new Refusal(forbidden);
  }
  if (await readRow(() => tx.request(), meta, code, [{}], true)) throw new Refusal([fe('code', 'duplicate', 'A member with this code already exists')]);
  return { code, name: ruled.row.name, values, rowScope, status: input.status ?? 'draft', warnings: ruled.warnings };
}

/** INSERT of a checked create plus its history snapshot. Returns the unmasked row. */
export async function insertMember(
  tx: sql.Transaction, _open: Open, meta: EntityMeta, checked: CheckedCreate, by: string, channel: Channel, changeRequestId: string | null,
): Promise<MemberRow> {
  const bag = new ParamBag();
  const cols = ['[code]', '[name]', '[scope1]', '[scope2]', '[scope3]', '[status]', '[modifiedBy]', '[validationStatus]', '[validationIssues]', ...meta.attributes.map((a) => ident(a.code))];
  const vals = [
    bag.add(CODE_FIELD, checked.code), bag.add(NAME_FIELD, checked.name),
    ...checked.rowScope.map((s, i) => bag.add(scopeField(i), s)),
    bag.add(STATUS_FIELD, checked.status), bag.add(BY_FIELD, by),
    bag.add(VSTATUS_FIELD, statusOf(checked.warnings)), bag.add(VISSUES_FIELD, issuesJson(checked.warnings)),
    ...meta.attributes.map((a) => bag.add(toField(a), checked.values[a.code] ?? null)),
  ];
  try {
    await bindParams(tx.request(), bag.params).query(`INSERT INTO ${table(meta)} (${cols.join(', ')}) VALUES (${vals.join(', ')})`);
  } catch (e) {
    const n = (e as { number?: number }).number;
    if (n === 2627 || n === 2601) throw new Refusal([fe('code', 'duplicate', 'A member with this code already exists')]);
    throw e;
  }
  const row = toMember(meta, (await readRow(() => tx.request(), meta, checked.code, [{}]))!);
  await writeHistory(tx, meta, row, by, channel, changeRequestId);
  return row;
}

/** The edit of name and attribute values, shared by updateMember and updateMembers. */
export const editMember = (input: { name?: string | null; values?: Record<string, unknown> }): Change => (stored, meta) => {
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

export const statusChange = (status: unknown): Change => Object.assign((stored: MemberRow): Next | FieldError[] => {
  if (!STATUSES.has(status as MemberStatus) || !TRANSITIONS[stored.status].includes(status as MemberStatus)) {
    return [fe('status', 'transition', 'Cannot change status from {status} to {p}', { status: stored.status, p: String(status) })];
  }
  return { values: { ...stored.values }, name: stored.name, status: status as MemberStatus };
}, { statusOnly: true as const });

/** Marks members of approval entities that have an open change request; the id only when the caller may see the request. */
export async function withPending(c: Pick<Ctx, 'db' | 'caller' | 'meta'>, rows: MemberRow[]): Promise<MemberRow[]> {
  if (c.meta.editMode !== 'approval' || !rows.length) return rows;
  const bag = new ParamBag();
  const key: FieldDef = { code: 'key', type: 'text', length: 64, mandatory: true };
  // Built before binding: bindParams binds only the parameters added so far.
  const text = `SELECT id, memberCode, kind, requestedBy, requestedById, scope1, scope2, scope3, currentScope1, currentScope2, currentScope3 FROM mdm.ChangeRequest
    WHERE modelCode = ${bag.add(key, c.meta.modelCode)} AND entityCode = ${bag.add(key, c.meta.code)} AND state = 'pending'
      AND memberCode IN (${rows.map((r) => bag.add(CODE_FIELD, r.code)).join(', ')})`;
  type Open = { id: string; memberCode: string; kind: string; requestedBy: string; requestedById: string | null } & Record<`${'scope' | 'currentScope'}${1 | 2 | 3}`, string | null>;
  const open = new Map(((await bindParams(c.db.request(), bag.params).query(text)).recordset as Open[])
    .map((o) => [o.memberCode.toLowerCase(), o]));
  return rows.map((row) => {
    const o = open.get(row.code.toLowerCase());
    if (!o) return row;
    const req = {
      requestedBy: o.requestedBy, requestedById: o.requestedById, scope: [o.scope1, o.scope2, o.scope3], currentScope: o.kind === 'create' ? null : [o.currentScope1, o.currentScope2, o.currentScope3],
    };
    return { ...row, pending: { requestId: canSeeRequest(c.caller, c.meta, req) ? String(o.id) : null, mine: isRequester(c.caller, req) } };
  });
}

/** Open (pending) change requests of an entity; used to lock edit mode and scope changes. */
export async function openRequestCount(db: { request(): sql.Request }, modelCode: string, entityCode: string): Promise<number> {
  const r = await db.request().input('m', sql.NVarChar(64), modelCode).input('e', sql.NVarChar(64), entityCode)
    .query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.ChangeRequest WHERE modelCode = @m AND entityCode = @e AND state = 'pending'`);
  return r.recordset[0].n;
}
