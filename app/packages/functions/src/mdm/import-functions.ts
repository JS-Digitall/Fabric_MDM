// Import Functions (phase 4a, B-09): previewImport dry-runs file rows through the normal save checks.
// Each row runs in its own transaction that is always rolled back, so the preview is exactly as strict as the save.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type {
  AttributeDto, FieldError, ImportChange, ImportPreviewRow, ImportResult, ImportRow, MdmFunctionsSchema, MemberRow, MemberValue, Result,
} from '@rayfin-app/shared';
import type { SqlContext } from '../db.js';
import { readableIn, requireScope, type FieldPolicy } from './authz.js';
import { toField, type EntityMeta } from './catalog.js';
import { propose } from './change-request-functions.js';
import {
  checkCreate, checkUpdate, context, editMember, fail, fe, maskMember, ok, readRow, Refusal, scopeOf, toMember, type Ctx,
} from './member-core.js';
import { coerce } from './validate.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();

/** Direct entities need `write`, approval entities `submit`; read is checked first so no access means Forbidden. */
export async function importContext(ctx: SqlContext, modelCode: string, entityCode: string): Promise<Ctx | Result<never>> {
  const c = await context(ctx, modelCode, entityCode, 'read');
  const op = c.meta.editMode === 'approval' ? 'submit' : 'write';
  return { ...c, scope: requireScope(c.caller, c.meta.modelCode, c.meta.code, op, c.meta.scopeAttrs) };
}

/** Decimal text without sign of zero, leading or trailing zeros: '12.50' and '12.5' compare equal. */
function decimalKey(s: string): string {
  const [int, frac = ''] = s.replace(/^-/, '').split('.');
  const mag = (int.replace(/^0+/, '') || '0') + (frac.replace(/0+$/, '') ? `.${frac.replace(/0+$/, '')}` : '');
  return s.startsWith('-') && mag !== '0' ? `-${mag}` : mag;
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

/** Runs `fn` in a transaction that is always rolled back. */
export async function dryRun<T>(db: sql.ConnectionPool, fn: (tx: sql.Transaction) => Promise<T>): Promise<T> {
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    return await fn(tx);
  } finally {
    await tx.rollback();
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
  const { meta, policy } = c;
  const approval = meta.editMode === 'approval';
  const refuse = (errors: FieldError[]) => { if (errors.length) throw new Refusal(errors); };
  try {
    refuse(blankErrors(row));
    const raw = await readRow(() => tx.request(), meta, row.code, c.scope);
    if (!raw) {
      const given = { name: row.name, values: row.values };
      let to: { name?: string | null; values?: Record<string, unknown> };
      if (approval) {
        const p = await propose(tx, c, 'create', row.code, null, given);
        refuse(await pendingErrors(tx, meta, p.code, 'create'));
        to = p.proposed;
      } else {
        to = await checkCreate(tx, c, row, true);
      }
      return { code: row.code, action: 'create', baseVersion: null, changes: changesOf(given, null, to) };
    }
    const stored = toMember(meta, raw);
    if (row.version !== undefined && row.version !== stored.version) {
      throw new Refusal([fe(null, 'conflict', `Changed since your export (version ${row.version}, now ${stored.version})`)]);
    }
    const left = dropEqual(meta, policy, stored, row);
    if (left.name === undefined && !Object.keys(left.values).length) return { code: row.code, action: 'unchanged', baseVersion: stored.version, changes: [] };
    let to: { name?: string | null; values?: Record<string, unknown> };
    if (approval) {
      const p = await propose(tx, c, 'update', stored.code, stored.version, left as { name?: string; values: Record<string, MemberValue> });
      refuse(await pendingErrors(tx, meta, stored.code, 'update'));
      to = p.proposed;
    } else {
      to = (await checkUpdate(tx, c, stored.code, stored.version, left.values, editMember(left), true)).next;
    }
    return { code: row.code, action: 'update', baseVersion: stored.version, changes: changesOf(left, maskMember(meta, policy, stored), to) };
  } catch (e) {
    if (e instanceof Refusal) return { code: row.code, action: 'error', errors: e.errors };
    // Missing and out-of-scope rows get the same answer: no existence oracle.
    if (e instanceof Error && e.message.startsWith('Forbidden:')) return { code: row.code, action: 'error', errors: [fe(null, 'invalid', 'You cannot change this member')] };
    throw e;
  }
}

const isRow = (r: unknown): r is ImportRow => r !== null && typeof r === 'object' && typeof (r as ImportRow).code === 'string'
  && (r as ImportRow).values !== null && typeof (r as ImportRow).values === 'object' && !Array.isArray((r as ImportRow).values);

udf.func('previewImport', async (input: In<'previewImport'>, ctx: SqlContext): Promise<Result<ImportPreviewRow[]>> => {
  const rows = input.rows;
  if (!Array.isArray(rows) || rows.length > 500) return fail([fe('rows', 'invalid', 'At most 500 rows per call')]);
  // Checked before any row: a malformed row fails the whole call.
  if (!rows.every(isRow)) return fail([fe('rows', 'invalid', 'Every row needs a code')]);
  const c = await importContext(ctx, input.modelCode, input.entityCode);
  if ('ok' in c) return c;
  const results: ImportPreviewRow[] = [];
  for (const row of rows) {
    try {
      results.push(await dryRun(c.db, (tx) => checkRow(tx, c, row)));
    } catch (e) {
      console.error(`previewImport ${c.meta.modelCode}.${c.meta.code}.${row.code}:`, e);
      results.push({ code: row.code, action: 'error', errors: [fe(null, 'invalid', 'Could not be checked, try again')] });
    }
  }
  return ok(results);
}, []);

// Task 2 implements the commit; registered now so the contract compiles.
// The parameter must be named `input` (contract); both are unused until then.
udf.func('importMembers', async (input: In<'importMembers'>, ctx: SqlContext): Promise<Result<ImportResult>> => {
  void input; void ctx;
  return fail([fe(null, 'invalid', 'Not implemented')]);
}, []);
