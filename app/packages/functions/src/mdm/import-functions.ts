// Import Functions (phase 4a, B-09): previewImport dry-runs file rows through the normal save checks; importMembers commits them.
// Each row runs in its own transaction (always rolled back in the preview), so the preview is exactly as strict as the save.
import { randomUUID } from 'node:crypto';
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type {
  AttributeDto, FieldError, ImportChange, ImportCommitRow, ImportPreviewRow, ImportResult, ImportResultRow, ImportRow, MdmFunctionsSchema, MemberRow, MemberValue, Result, ValidationIssue,
} from '@rayfin-app/shared';
import type { SqlContext } from '../db.js';
import { readableIn, requireScope, type FieldPolicy } from './authz.js';
import { toField, type EntityMeta } from './catalog.js';
import { propose, submitOne } from './change-request-functions.js';
import { mineSql } from './change-requests.js';
import {
  assertOpen, checkCreate, checkUpdate, context, editMember, fail, fe, inTx, insertMember, maskMember, ok, readRow, Refusal, rollbackQuietly, scopeOf, shownIssues, toMember, writeUpdate,
  type Checked, type Ctx,
} from './member-core.js';
import { decimalKey, matchDuplicates, type Candidate, type PoolRow } from './duplicates.js';
import { keyTypes, loadPool, visibleRules } from './duplicate-functions.js';
import { coerce } from './validate.js';
import { refuse as userError } from './refuse.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();
/** Possible duplicates named per preview row. */
const MAX_FLAGGED = 5;
/** Time the import preview spends on duplicate flags per call. */
const FLAG_BUDGET_MS = 60_000;

/**
 * Direct entities need `write`, approval entities `submit`; read is checked first so no access means Forbidden.
 * `readScope` stays for the duplicate check, which looks wherever the caller can read.
 */
export async function importContext(ctx: SqlContext, modelCode: string, entityCode: string): Promise<(Ctx & { readScope: Ctx['scope'] }) | Result<never>> {
  const c = await context(ctx, modelCode, entityCode, 'read');
  const op = c.meta.editMode === 'approval' ? 'submit' : 'write';
  return { ...c, readScope: c.scope, scope: requireScope(c.caller, c.meta.modelCode, c.meta.code, op, c.meta.scopeAttrs) };
}

/** Whether a file value equals the stored canonical value once both are read as the attribute's type. */
function sameValue(a: AttributeDto, given: unknown, stored: MemberValue): boolean {
  const c = coerce(toField(a), given === '' && a.dataType !== 'text' ? null : given);
  if (!c.ok) return false;
  if (c.value === null || stored === null) return c.value === stored;
  switch (a.dataType) {
    case 'decimal': return decimalKey(String(c.value)) === decimalKey(String(stored));
    case 'date': return Date.parse(String(c.value)) === Date.parse(String(stored));
    case 'reference': return String(c.value).toLowerCase() === String(stored).toLowerCase(); // the DB collation ignores case
    default: return c.value === stored;
  }
}

/**
 * The given fields that differ from the stored row. Fields the caller can't read are kept even when equal:
 * dropping them would reveal the hidden value; they fail later with forbiddenField.
 */
export function dropEqual(meta: EntityMeta, policy: FieldPolicy, stored: MemberRow, row: ImportRow): { name?: string; values: Record<string, unknown> } {
  const readable = readableIn(policy, scopeOf(meta, stored.values));
  const byCode = new Map(meta.attributes.map((a) => [a.code, a]));
  const values = Object.fromEntries(Object.entries(row.values).filter(([k, v]) => {
    const a = byCode.get(k);
    return !a || !readable.has(k) || !sameValue(a, v, stored.values[k]);
  }));
  const name = typeof row.name === 'string' ? row.name.trim() || null : row.name;
  return { ...(row.name !== undefined && name !== stored.name && { name: row.name }), values };
}

/** An open change request on `code` (the predicate of UX_ChangeRequest_open), as the error its insert would give. */
export async function pendingErrors(tx: sql.Transaction, meta: EntityMeta, code: string, kind: 'create' | 'update'): Promise<FieldError[]> {
  const r = await tx.request().input('m', sql.NVarChar(64), meta.modelCode).input('e', sql.NVarChar(64), meta.code).input('c', sql.NVarChar(100), code)
    .query<{ n: number }>(`SELECT COUNT(*) AS n FROM mdm.ChangeRequest WHERE modelCode = @m AND entityCode = @e AND memberCode = @c AND state = 'pending'`);
  if (!r.recordset[0].n) return [];
  return [kind === 'create'
    ? fe('code', 'duplicate', 'A member with this code is already requested')
    : fe(null, 'pending', 'A change is already pending for this member')];
}

const blank = (v: unknown) => v === null || (typeof v === 'string' && !v.trim());

/** A file row never clears a field: blank cells are left out by the client, so a blank value here is refused. */
export function blankErrors(row: ImportRow): FieldError[] {
  return [
    ...(row.name !== undefined && blank(row.name) ? ['name'] : []),
    ...Object.keys(row.values).filter((k) => blank(row.values[k])),
  ].map((f) => fe(f, 'invalid', 'Blank values are not imported'));
}

/** `status` sets a new member's status only: draft or active, direct entities only. */
export function statusErrors(meta: EntityMeta, row: ImportRow): FieldError[] {
  if (row.status === undefined) return [];
  return meta.editMode === 'direct' && (row.status === 'draft' || row.status === 'active') ? [] : [fe('status', 'invalid', 'Status can be draft or active, on entities without approval')];
}

/** The checked update writes nothing new: rules (derive, default) brought every changed field back to its stored value. */
const sameAfterRules = (meta: EntityMeta, { stored, next }: Checked) =>
  next.name === stored.name && meta.attributes.every((a) => sameValue(a, next.values[a.code] ?? null, stored.values[a.code] ?? null));

type Left = ReturnType<typeof dropEqual>;
type Proposed = { name?: string; values: Record<string, MemberValue> };
const isEmpty = (left: Left) => left.name === undefined && !Object.keys(left.values).length;
const refuse = (errors: FieldError[]) => { if (errors.length) throw new Refusal(errors); };

/** The update steps preview and commit share once the stored row is read: file version, then dropping equal values. */
function staged(c: Ctx, raw: Record<string, unknown>, row: ImportRow): { stored: MemberRow; left: Left } {
  const stored = toMember(c.meta, raw);
  if (row.version !== undefined && row.version !== stored.version) {
    throw new Refusal([fe(null, 'conflict', 'Changed since your export (version {version}, now {version2})', { version: row.version, version2: stored.version })]);
  }
  return { stored, left: dropEqual(c.meta, c.policy, stored, row) };
}

/** Runs `fn` in a transaction that is always rolled back. */
export async function dryRun<T>(db: sql.ConnectionPool, fn: (tx: sql.Transaction) => Promise<T>): Promise<T> {
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    return await fn(tx);
  } finally {
    await rollbackQuietly(tx);
  }
}

/** One change per given field: `from` as the caller may see the stored row (null when masked or new), `to` as the save would write it. */
function changesOf(given: { name?: unknown; values: Record<string, unknown> }, from: MemberRow | null, to: { name?: string | null; values?: Record<string, unknown> }): ImportChange[] {
  return [
    ...(given.name !== undefined ? [{ field: 'name', from: from?.name ?? null, to: to.name ?? null }] : []),
    ...Object.keys(given.values).map((k) => ({ field: k, from: from?.values[k] ?? null, to: (to.values?.[k] ?? null) as MemberValue })),
  ];
}

/**
 * Classifies one row with every check of the real save, in the caller's transaction: blank values, file version, then dropping
 * equal values, then checkUpdate/checkCreate (direct) or propose plus the open-request check (approval).
 */
export async function checkRow(tx: sql.Transaction, c: Ctx, row: ImportRow): Promise<ImportPreviewRow> {
  return (await classify(tx, c, row)).row;
}

/** checkRow plus, for create/update rows, the member as it would be after the save (for the duplicate check). */
async function classify(tx: sql.Transaction, c: Ctx, row: ImportRow): Promise<{ row: ImportPreviewRow; candidate?: Candidate }> {
  const { meta, policy } = c;
  const approval = meta.editMode === 'approval';
  let warnings: ValidationIssue[] = [];
  try {
    refuse([...blankErrors(row), ...statusErrors(meta, row)]);
    const raw = await readRow(() => tx.request(), meta, row.code, c.scope);
    if (!raw) {
      const given = { name: row.name, values: row.values };
      let to: { name?: string | null; values?: Record<string, unknown> };
      if (approval) {
        const p = await propose(tx, c, 'create', row.code, null, given);
        refuse(await pendingErrors(tx, meta, p.code, 'create'));
        warnings = shownIssues(policy, p.warnings, p.scope);
        to = p.proposed;
      } else {
        const checked = await checkCreate(tx, c, row, true);
        warnings = shownIssues(policy, checked.warnings, checked.rowScope);
        to = checked;
      }
      return {
        row: {
          code: row.code, action: 'create', baseVersion: null, changes: [...changesOf(given, null, to), ...(row.status ? [{ field: 'status', from: null, to: row.status }] : [])],
          ...(warnings.length && { warnings }),
        },
        candidate: { code: row.code, name: to.name ?? null, values: (to.values ?? {}) as Record<string, MemberValue> },
      };
    }
    const { stored, left } = staged(c, raw, row);
    if (isEmpty(left)) return { row: { code: row.code, action: 'unchanged', baseVersion: stored.version, changes: [] } };
    let to: { name?: string | null; values?: Record<string, unknown> };
    if (approval) {
      const p = await propose(tx, c, 'update', stored.code, stored.version, left as Proposed);
      if (sameAfterRules(meta, p.checked!)) return { row: { code: row.code, action: 'unchanged', baseVersion: stored.version, changes: [] } };
      refuse(await pendingErrors(tx, meta, stored.code, 'update'));
      warnings = shownIssues(policy, p.warnings, p.scope);
      to = p.proposed;
    } else {
      const checked = await checkUpdate(tx, c, stored.code, stored.version, left.values, editMember(left), true);
      if (sameAfterRules(meta, checked)) return { row: { code: row.code, action: 'unchanged', baseVersion: stored.version, changes: [] } };
      warnings = shownIssues(policy, checked.warnings ?? [], checked.rowScope);
      to = checked.next;
    }
    return {
      row: {
        code: row.code, action: 'update', baseVersion: stored.version, changes: changesOf(left, maskMember(meta, policy, stored), to), ...(warnings.length && { warnings }),
      },
      candidate: {
        code: stored.code,
        name: to.name !== undefined ? to.name : stored.name,
        values: { ...stored.values, ...(to.values ?? {}) } as Record<string, MemberValue>,
      },
    };
  } catch (e) {
    if (e instanceof Refusal) return { row: { code: row.code, action: 'error', errors: e.errors } };
    // Missing and out-of-scope rows get the same answer: no existence oracle.
    if (e instanceof Error && e.message.startsWith('Forbidden:')) return { row: { code: row.code, action: 'error', errors: [fe(null, 'invalid', 'You cannot change this member')] } };
    throw e;
  }
}

const forbidden = (c: Ctx, code: string) => userError(`Forbidden: write on ${c.meta.modelCode}.${c.meta.code}.${code}`);

/**
 * Commits one row: blank values first, then (updates) the stored row, file version, equal-value drop and the normal checks.
 * Direct entities write with history channel `import`; approval entities submit a request with channel `import` in `batchId`.
 * Throws Refusal or `Forbidden:` like the save Functions.
 */
async function commitRow(c: Ctx, row: ImportCommitRow, batchId: string): Promise<ImportResultRow> {
  const { meta, caller } = c;
  const { code, expectedVersion } = row;
  refuse([...blankErrors(row), ...statusErrors(meta, row)]);
  const done = (action: 'created' | 'updated' | 'requested'): ImportResultRow => ({ code, ok: true, action });
  const result = (r: Result<unknown>, action: 'created' | 'updated' | 'requested') => (r.ok ? done(action) : { code, ok: false as const, errors: r.errors });
  if (meta.editMode === 'approval') {
    if (expectedVersion === null) return result(await submitOne(c, 'create', code, null, { name: row.name, values: row.values }, 'import', batchId), 'requested');
    // Unlocked read: submitOne re-reads under lock and checks expectedVersion.
    const raw = await readRow(() => c.db.request(), meta, code, c.scope);
    if (!raw) throw forbidden(c, code);
    const { left } = staged(c, raw, row);
    if (isEmpty(left)) return done('updated');
    // A row the rules bring back to its stored values files no request (checked in a rolled-back transaction; submitOne checks again).
    const p = await dryRun(c.db, (tx) => propose(tx, c, 'update', code, expectedVersion, left as Proposed));
    if (sameAfterRules(meta, p.checked!)) return done('updated');
    return result(await submitOne(c, 'update', code, expectedVersion, left as Proposed, 'import', batchId), 'requested');
  }
  return result(await inTx(c.db, async (tx) => {
    const open = await assertOpen(tx, meta.modelCode, caller);
    if (expectedVersion === null) {
      await insertMember(tx, open, meta, await checkCreate(tx, c, row, true), caller.email, 'import', null);
      return ok(null);
    }
    const raw = await readRow(() => tx.request(), meta, code, c.scope, true);
    if (!raw) throw forbidden(c, code);
    const { left } = staged(c, raw, row);
    if (isEmpty(left)) return ok(null);
    const checked = await checkUpdate(tx, c, code, expectedVersion, left.values, editMember(left), true);
    if (!sameAfterRules(meta, checked)) await writeUpdate(tx, open, meta, checked, expectedVersion, caller.email, 'import', null);
    return ok(null);
  }), expectedVersion === null ? 'created' : 'updated');
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A passed batch id is the caller's own import run in this entity: at least one request, all theirs and here. */
async function batchOk(c: Ctx, batchId: unknown): Promise<boolean> {
  if (typeof batchId !== 'string' || !GUID.test(batchId)) return false;
  const r = await c.db.request().input('b', sql.UniqueIdentifier, batchId).input('me', sql.NVarChar(254), c.caller.email).input('meId', sql.NVarChar(128), c.caller.userId)
    .input('m', sql.NVarChar(64), c.meta.modelCode).input('e', sql.NVarChar(64), c.meta.code)
    .query<{ n: number; foreign: number }>(`SELECT COUNT(*) AS n, COUNT(CASE WHEN NOT ${mineSql('@meId', '@me')} OR modelCode <> @m OR entityCode <> @e THEN 1 END) AS [foreign]
            FROM mdm.ChangeRequest WHERE batchId = @b`);
  return r.recordset[0].n > 0 && r.recordset[0].foreign === 0;
}

const isRow = (r: unknown): r is ImportRow => r !== null && typeof r === 'object' && typeof (r as ImportRow).code === 'string'
  && (r as ImportRow).values !== null && typeof (r as ImportRow).values === 'object' && !Array.isArray((r as ImportRow).values);

/** The call-level row checks of both Functions, before any row runs: a malformed row fails the whole call. */
function rowsError(rows: unknown): Result<never> | null {
  if (!Array.isArray(rows) || rows.length > 500) return fail([fe('rows', 'invalid', 'At most 500 rows per call')]);
  return rows.every(isRow) ? null : fail([fe('rows', 'invalid', 'Every row needs a code')]);
}

udf.func('previewImport', async (input: In<'previewImport'>, ctx: SqlContext): Promise<Result<ImportPreviewRow[]>> => {
  const rows = input.rows;
  const bad = rowsError(rows);
  if (bad) return bad;
  const c = await importContext(ctx, input.modelCode, input.entityCode);
  if ('ok' in c) return c;
  const results: ImportPreviewRow[] = [];
  const candidates = new Map<ImportPreviewRow, Candidate>();
  for (const row of rows) {
    try {
      const r = await dryRun(c.db, (tx) => classify(tx, c, row));
      results.push(r.row);
      if (r.candidate) candidates.set(r.row, r.candidate);
    } catch (e) {
      console.error(`previewImport ${c.meta.modelCode}.${c.meta.code}.${row.code}:`, e);
      results.push({ code: row.code, action: 'error', errors: [fe(null, 'invalid', 'Could not be checked, try again')] });
    }
  }
  await flagDuplicates({ ...c, scope: c.readScope }, candidates);
  return ok(results);
}, []);

/** Candidates per prefiltered pool read: each adds up to MAX_RULES x fields parameters, and a request takes at most 2,100. */
const CHUNK = 100;

/**
 * Marks create/update rows with up to MAX_FLAGGED codes of possible duplicates. Rows the check did not reach (pool truncated,
 * budget spent) are marked `duplicatesUnchecked`. shortcut: similar-only rules still scan up to SCAN_CAP members; set-based fuzzy blocking comes with match and merge in 3.0.
 */
export async function flagDuplicates(c: Ctx, candidates: Map<ImportPreviewRow, Candidate>, budgetMs = FLAG_BUDGET_MS): Promise<void> {
  const rules = visibleRules(c);
  if (!rules.length || !candidates.size) return;
  const entries = [...candidates].filter(([row]) => row.action !== 'error');
  try {
    let pool: PoolRow[];
    let truncated = false;
    if (rules.every((r) => r.fields.some((f) => f.method === 'exact'))) {
      const exactFields = rules.reduce((n, r) => n + r.fields.filter((f) => f.method === 'exact').length, 0);
      const size = Math.max(1, Math.min(CHUNK, Math.floor(1500 / exactFields)));
      const byCode = new Map<string, PoolRow>();
      for (let i = 0; i < entries.length; i += size) {
        const part = await loadPool(c, rules, entries.slice(i, i + size).map(([, cand]) => cand));
        truncated ||= part.truncated;
        for (const r of part.rows) byCode.set(r.code, r);
      }
      pool = [...byCode.values()];
    } else {
      ({ rows: pool, truncated } = await loadPool(c, rules, null));
    }
    const types = keyTypes(c.meta);
    const deadline = Date.now() + budgetMs;
    for (const [row, candidate] of entries) {
      if (row.action === 'error') continue;
      // Flags are advice: past the budget the remaining rows are marked unchecked rather than failing the preview.
      const late = Date.now() > deadline;
      if (late || truncated) row.duplicatesUnchecked = true;
      if (late) continue;
      const found = matchDuplicates(rules, types, candidate, pool);
      if (found.length) row.duplicates = found.slice(0, MAX_FLAGGED).map((x) => x.code);
    }
  } catch (e) {
    // Flags are advice: the preview stands without them, and says so.
    console.error(`previewImport duplicates ${c.meta.modelCode}.${c.meta.code}:`, e);
    for (const [row] of entries) if (row.action !== 'error') row.duplicatesUnchecked = true;
  }
}

udf.func('importMembers', async (input: In<'importMembers'>, ctx: SqlContext): Promise<Result<ImportResult>> => {
  const rows = input.rows;
  const bad = rowsError(rows);
  if (bad) return bad;
  const c = await importContext(ctx, input.modelCode, input.entityCode);
  if ('ok' in c) return c;
  const approval = c.meta.editMode === 'approval';
  if (approval && input.batchId !== undefined && !(await batchOk(c, input.batchId))) return fail([fe('batchId', 'invalid', 'Unknown batch')]);
  const batchId = input.batchId ?? randomUUID();
  const results: ImportResultRow[] = [];
  for (const row of rows) {
    const code = row.code;
    try {
      results.push(await commitRow(c, row, batchId));
    } catch (e) {
      if (e instanceof Refusal) {
        results.push({ code, ok: false, errors: e.errors });
        continue;
      }
      // Missing and out-of-scope rows get the same answer: no existence oracle.
      if (e instanceof Error && e.message.startsWith('Forbidden:')) {
        results.push({ code, ok: false, errors: [fe(null, 'invalid', 'You cannot change this member')] });
        continue;
      }
      // Earlier rows are committed, so throwing would hide their results; report this row and go on.
      console.error(`importMembers ${c.meta.modelCode}.${c.meta.code}.${code}:`, e);
      results.push({ code, ok: false, errors: [fe(null, 'invalid', 'Could not be saved, try again')] });
    }
  }
  return ok({ batchId: approval ? batchId : null, rows: results });
}, []);
