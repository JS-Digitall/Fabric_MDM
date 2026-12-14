// Duplicate rule Functions (phase 4b, B-11): administrators keep up to 10 rules per entity; findDuplicates flags
// possible duplicates of a member being entered among the members the caller can read. Flags only; nothing is blocked.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import type { DataType, DuplicateResult, DuplicateRuleDto, DuplicateRuleField, MdmFunctionsSchema, MemberValue, Result } from '@rayfin-app/shared';
import type { SqlContext } from '../db.js';
import { bindParams, ident, ParamBag, scopePredicate, selectList, SYSTEM_FIELDS, type FieldDef } from '../query.js';
import { toField, type EntityMeta } from './catalog.js';
import { DEFAULT_THRESHOLD, matchDuplicates, MAX_RULES, ruleErrors, valueKey, type Candidate, type PoolRow } from './duplicates.js';
import { context, fail, fe, inTx, ok, Refusal, table, toMember, type Ctx } from './member-core.js';
import { coerce } from './validate.js';

type In<K extends keyof MdmFunctionsSchema> = MdmFunctionsSchema[K]['input']['input'];

const udf = new UserDataFunctions();

/** Members scanned per check; a bigger entity is checked in part and the result says `truncated`. */
export const SCAN_CAP = 50_000;
export const MAX_MATCHES = 20;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_FIELD = SYSTEM_FIELDS.find((f) => f.code === 'name')!;
const CODE_FIELD = SYSTEM_FIELDS.find((f) => f.code === 'code')!;
// Space, tab, LF, CR and no-break space.
const WS = `NCHAR(32) + NCHAR(9) + NCHAR(10) + NCHAR(13) + NCHAR(160)`;
const unknownRule = () => fail<never>([fe(null, 'invalid', 'Unknown rule')]);
const sameId = (a: string, b: unknown) => a.toLowerCase() === String(b).toLowerCase();

/** Data type of every field a rule can use: `name` and each attribute. */
export function keyTypes(meta: EntityMeta): Record<string, DataType> {
  return { name: 'text', ...Object.fromEntries(meta.attributes.map((a) => [a.code, a.dataType])) };
}

/** Rules whose fields the caller can read on every member they can see; other rules are skipped (no hidden-value leak). */
export function visibleRules(c: Pick<Ctx, 'meta' | 'policy'>): DuplicateRuleDto[] {
  return c.meta.duplicateRules.filter((r) => r.fields.every((f) => f.field === 'name' || c.policy.readEverywhere.has(f.field)));
}

/** The candidate's name and rule-field values in stored form; a value that doesn't fit its type is blank. */
function candidateOf(meta: EntityMeta, input: { code?: unknown; name?: unknown; values?: unknown }): Candidate {
  const given = (input.values && typeof input.values === 'object' ? input.values : {}) as Record<string, unknown>;
  const values: Record<string, MemberValue> = {};
  for (const a of meta.attributes) {
    if (!Object.hasOwn(given, a.code)) continue;
    const c = coerce(toField(a), given[a.code]);
    values[a.code] = c.ok ? (c.value as MemberValue) : null;
  }
  return { code: typeof input.code === 'string' ? input.code : undefined, name: typeof input.name === 'string' ? input.name : null, values };
}

/**
 * Members in the caller's read scope, retired and `excludeCode` left out, at most SCAN_CAP. With `prefilter`
 * (every rule has an exact field), only members equal on the exact fields of some rule for some candidate are read.
 */
export async function loadPool(c: Ctx, rules: DuplicateRuleDto[], prefilter: Candidate[] | null, excludeCode?: string): Promise<{ rows: PoolRow[]; truncated: boolean }> {
  const bag = new ParamBag();
  const where = [`[status] <> 'retired'`];
  const sp = scopePredicate(c.scope, bag);
  if (sp) where.push(sp);
  if (excludeCode) where.push(`[code] <> ${bag.add(CODE_FIELD, excludeCode)}`);
  if (prefilter) {
    const defs = new Map<string, FieldDef>([['name', NAME_FIELD], ...c.meta.attributes.map((a) => [a.code, toField(a)] as [string, FieldDef])]);
    const types = keyTypes(c.meta);
    const anyRule = prefilter.flatMap((cand) => {
      const valueOf = (f: DuplicateRuleField) => (f.field === 'name' ? cand.name : cand.values[f.field]);
      // A rule with a blank field never matches this candidate.
      return rules.filter((r) => !r.fields.some((f) => valueKey(types[f.field], f.method, valueOf(f)) === null)).map((r) => r.fields.filter((f) => f.method === 'exact').map((f) => {
        const def = defs.get(f.field)!;
        const v = valueOf(f);
        // Text compares trimmed of the same whitespace JS trim() drops most often; the DB collation ignores case like valueKey does.
        return def.type === 'text'
          ? `TRIM(${WS} FROM ${ident(f.field)}) = ${bag.add({ ...def, length: null }, String(v).trim())}`
          : `${ident(f.field)} = ${bag.add(def, v)}`;
      }).join(' AND '));
    });
    where.push(anyRule.length ? `((${anyRule.join(') OR (')}))` : '1 = 0');
  }
  bag.params.top = { type: sql.Int, value: SCAN_CAP + 1 };
  const text = `SELECT TOP (@top) ${selectList(c.meta.fields)} FROM ${table(c.meta)} WHERE ${where.join(' AND ')} ORDER BY [code]`;
  const r = await bindParams(c.db.request(), bag.params).query<Record<string, unknown>>(text);
  const rows = r.recordset.slice(0, SCAN_CAP).map((raw) => {
    const m = toMember(c.meta, raw);
    return { code: m.code, name: m.name, status: m.status, values: m.values };
  });
  return { rows, truncated: r.recordset.length > SCAN_CAP };
}

/** Possible duplicates of `candidate` by the caller's visible rules, best MAX_MATCHES. */
export async function duplicatesOf(c: Ctx, candidate: Candidate): Promise<DuplicateResult> {
  const types = keyTypes(c.meta);
  const blank = (f: DuplicateRuleField) => valueKey(types[f.field], f.method, f.field === 'name' ? candidate.name : candidate.values[f.field]) === null;
  const rules = visibleRules(c).filter((r) => !r.fields.some(blank));
  if (!rules.length) return { matches: [], truncated: false };
  const prefilter = rules.every((r) => r.fields.some((f) => f.method === 'exact')) ? candidate : null;
  const pool = await loadPool(c, rules, prefilter && [prefilter], candidate.code);
  return { matches: matchDuplicates(rules, types, candidate, pool.rows).slice(0, MAX_MATCHES), truncated: pool.truncated };
}

udf.func('findDuplicates', async (input: In<'findDuplicates'>, ctx: SqlContext): Promise<DuplicateResult> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'read');
  return duplicatesOf(c, candidateOf(c.meta, input));
});

/** Stored form: `name` or the attribute's own code; threshold only on fuzzy fields (default 0.85). */
function storedFields(meta: EntityMeta, fields: DuplicateRuleField[]): DuplicateRuleField[] {
  return fields.map((f) => {
    const field = f.field.toLowerCase() === 'name' ? 'name' : meta.attributes.find((a) => a.code.toLowerCase() === f.field.toLowerCase())!.code;
    return f.method === 'fuzzy' ? { field, method: f.method, threshold: f.threshold ?? DEFAULT_THRESHOLD } : { field, method: f.method };
  });
}

udf.func('saveDuplicateRule', async (input: In<'saveDuplicateRule'>, ctx: SqlContext): Promise<Result<DuplicateRuleDto>> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'admin');
  const id = input.id;
  const existing = c.meta.duplicateRules;
  if (id !== undefined && id !== null && !existing.some((r) => sameId(r.id, id))) return unknownRule();
  const errors = ruleErrors(c.meta.attributes, existing.filter((r) => !(id && sameId(r.id, id))), input);
  if (errors.length) return fail(errors);
  const name = input.name.trim();
  const fields = storedFields(c.meta, input.fields);
  try {
    return await inTx(c.db, async (tx) => {
      const rq = () => tx.request().input('e', sql.UniqueIdentifier, c.meta.id).input('n', sql.NVarChar(200), name)
        .input('f', sql.NVarChar(4000), JSON.stringify(fields)).input('by', sql.NVarChar(254), c.caller.email);
      if (id) {
        await rq().input('id', sql.UniqueIdentifier, id)
          .query('UPDATE mdm.DuplicateRule SET name = @n, fields = @f, updatedBy = @by, updatedAt = SYSUTCDATETIME() WHERE id = @id AND entityId = @e');
        return ok({ id: existing.find((r) => sameId(r.id, id))!.id, name, fields });
      }
      const n = await rq().query<{ n: number }>('SELECT COUNT(*) AS n FROM mdm.DuplicateRule WITH (UPDLOCK, HOLDLOCK) WHERE entityId = @e');
      if (n.recordset[0].n >= MAX_RULES) throw new Refusal([fe(null, 'invalid', 'At most {MAX_RULES} rules per entity', { MAX_RULES })]);
      const r = await rq().query<{ id: string }>('INSERT INTO mdm.DuplicateRule (entityId, name, fields, updatedBy) OUTPUT inserted.id VALUES (@e, @n, @f, @by)');
      return ok({ id: String(r.recordset[0].id), name, fields });
    });
  } catch (e) {
    // A concurrent save took the name first (UQ_DuplicateRule_entity_name).
    if ((e as { number?: number }).number === 2627 || (e as { number?: number }).number === 2601) {
      return fail([fe('name', 'duplicate', 'A rule with this name already exists')]);
    }
    throw e;
  }
});

udf.func('deleteDuplicateRule', async (input: In<'deleteDuplicateRule'>, ctx: SqlContext): Promise<Result<null>> => {
  const c = await context(ctx, input.modelCode, input.entityCode, 'admin');
  if (typeof input.id !== 'string' || !GUID.test(input.id)) return unknownRule();
  const r = await c.db.request().input('id', sql.UniqueIdentifier, input.id).input('e', sql.UniqueIdentifier, c.meta.id)
    .query('DELETE FROM mdm.DuplicateRule WHERE id = @id AND entityId = @e');
  return r.rowsAffected[0] ? ok(null) : unknownRule();
});
