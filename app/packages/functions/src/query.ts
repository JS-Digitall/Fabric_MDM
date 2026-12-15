// Runtime DDL from metadata + typed filter -> parameterized, keyset-paged SQL.
import sql from 'mssql';
import { RESERVED_ATTRIBUTE_CODES as SHARED_RESERVED_ATTRIBUTE_CODES, RESERVED_SCHEMAS as SHARED_RESERVED_SCHEMAS } from '@rayfin-app/shared';
import type { DataType, FilterOp, MemberQuery, OrderBy } from '@rayfin-app/shared';
import { ENTITY_INDEXES } from './migrations/index.js';
import { refuse } from './mdm/refuse.js';

export interface FieldDef {
  code: string;
  type: DataType | 'uuid' | 'status';
  length?: number | null;
  precision?: number | null;
  scale?: number | null;
  mandatory: boolean;
  reference?: { modelCode: string; entityCode: string } | null;
}

/** Fixed columns of every entity table. */
export const SYSTEM_FIELDS: FieldDef[] = [
  { code: 'id', type: 'uuid', mandatory: true },
  { code: 'code', type: 'text', length: 100, mandatory: true },
  { code: 'name', type: 'text', length: 200, mandatory: false },
  { code: 'status', type: 'status', mandatory: true },
  { code: 'scope1', type: 'text', length: 100, mandatory: false },
  { code: 'scope2', type: 'text', length: 100, mandatory: false },
  { code: 'scope3', type: 'text', length: 100, mandatory: false },
  { code: 'version', type: 'int', mandatory: true },
  { code: 'modifiedBy', type: 'text', length: 254, mandatory: false },
  { code: 'modifiedAt', type: 'date', mandatory: true },
];

// releaseNumber/publishedAt are the publication table's own columns (phase 5b).
export const RESERVED_ATTRIBUTE_CODES = new Set(SHARED_RESERVED_ATTRIBUTE_CODES);

/** One assignment's row scope; groups are OR'ed, keys inside a group AND'ed. `{}` = unrestricted. */
export type ScopeGroup = Partial<Record<'scope1' | 'scope2' | 'scope3', string>>;

export interface SqlParam { type: sql.ISqlType | (() => sql.ISqlType); value: unknown }

const IDENT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const MAX_PAGE = 500;
const MAX_IN = 500;

export function ident(name: string): string {
  if (typeof name !== 'string' || !IDENT.test(name)) throw refuse(`Invalid identifier: ${String(name)}`);
  return `[${name}]`;
}

// Model codes become SQL schemas; these hold system objects and must never be reachable.
export const RESERVED_SCHEMAS = new Set(SHARED_RESERVED_SCHEMAS);

export function schemaIdent(model: string): string {
  if (typeof model === 'string' && RESERVED_SCHEMAS.has(model.toLowerCase())) throw refuse(`Reserved schema name: ${model}`);
  return ident(model);
}

const isInt = (v: unknown, min: number, max: number): v is number =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

function textLength(f: FieldDef): number | 'max' {
  if (f.length === undefined || f.length === null) return 'max';
  if (!isInt(f.length, 1, Number.MAX_SAFE_INTEGER)) throw refuse(`Invalid text length for ${f.code}`);
  return f.length > 4000 ? 'max' : f.length;
}

function decimalSpec(f: FieldDef): [number, number] {
  const p = f.precision ?? 18, s = f.scale ?? 2;
  if (!isInt(p, 1, 38) || !isInt(s, 0, p)) throw refuse(`Invalid decimal precision/scale for ${f.code}`);
  return [p, s];
}

// FieldDef arrives from JSON metadata, so every number spliced into DDL is checked at runtime.
export function columnType(f: FieldDef): string {
  switch (f.type) {
    case 'text': return `nvarchar(${textLength(f)})`;
    case 'int': return 'int';
    case 'decimal': { const [p, s] = decimalSpec(f); return `decimal(${p},${s})`; }
    // ms precision: mssql returns JS Dates (ms), so finer values would break keyset cursors.
    case 'date': return 'datetime2(3)';
    case 'bool': return 'bit';
    case 'reference': return 'nvarchar(100)';
    case 'uuid': return 'uniqueidentifier';
    case 'status': return 'nvarchar(20)';
    default: throw new Error(`Unknown attribute type for ${f.code}: ${String((f as FieldDef).type)}`);
  }
}

/** Typed parameter for a value of field `f`; decimals travel as text and are CAST in SQL. */
export function paramFor(f: FieldDef, value: unknown): { sqlRef: (name: string) => string; param: SqlParam } {
  const at = (name: string) => `@${name}`;
  switch (f.type) {
    case 'decimal': {
      const [p, s] = decimalSpec(f);
      return { sqlRef: (n) => `CAST(@${n} AS decimal(${p},${s}))`, param: { type: sql.NVarChar(60), value: value === null ? null : String(value) } };
    }
    case 'int': return { sqlRef: at, param: { type: sql.Int, value } };
    case 'bool': return { sqlRef: at, param: { type: sql.Bit, value } };
    case 'date': return { sqlRef: at, param: { type: sql.DateTime2(3), value: value === null || value instanceof Date ? value : new Date(String(value)) } };
    case 'uuid': return { sqlRef: at, param: { type: sql.UniqueIdentifier, value } };
    case 'status': return { sqlRef: at, param: { type: sql.NVarChar(20), value } };
    case 'reference': return { sqlRef: at, param: { type: sql.NVarChar(100), value } };
    case 'text': { const len = textLength(f); return { sqlRef: at, param: { type: sql.NVarChar(len === 'max' ? sql.MAX : len), value } }; }
    default: throw new Error(`Unknown attribute type for ${f.code}`);
  }
}

/** Collects typed parameters while building a statement. */
export class ParamBag {
  readonly params: Record<string, SqlParam> = {};
  private n = 0;
  add(f: FieldDef, value: unknown): string {
    const name = `p${this.n++}`;
    const { sqlRef, param } = paramFor(f, value);
    this.params[name] = param;
    return sqlRef(name);
  }
}

export function bindParams(rq: sql.Request, params: Record<string, SqlParam>): sql.Request {
  for (const [k, p] of Object.entries(params)) rq.input(k, p.type, p.value);
  return rq;
}

/** Select list for `fields`, always starting with [id]; decimals come back as exact strings. */
export function selectList(fields: FieldDef[]): string {
  const cols = fields.some((f) => f.code === 'id') ? fields : [SYSTEM_FIELDS[0], ...fields];
  return cols.map((f) => (f.type === 'decimal' ? `CONVERT(nvarchar(60), ${ident(f.code)}) AS ${ident(f.code)}` : ident(f.code))).join(', ');
}

const COMPARE: Partial<Record<FilterOp, string>> = { eq: '=', ne: '<>', lt: '<', le: '<=', gt: '>', ge: '>=' };
const LIKE_TYPES = new Set<FieldDef['type']>(['text', 'reference', 'status']);
const likeEscape = (v: string) => v.replace(/[\\%_[]/g, (c) => `\\${c}`);
const SCOPE_FIELD = (k: string): FieldDef => ({ code: k, type: 'text', length: 100, mandatory: false });

function decodeCursor(after: string, expected: number): (string | number | boolean | null)[] {
  let values: unknown;
  try {
    values = JSON.parse(Buffer.from(after, 'base64').toString('utf8'));
  } catch {
    throw refuse('Invalid cursor');
  }
  const primitive = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
  if (!Array.isArray(values) || values.length !== expected || !values.every(primitive)) throw refuse('Invalid cursor');
  return values as (string | number | boolean | null)[];
}

/**
 * Builds a parameterized keyset-paged SELECT. Only fields in `readable` can be selected, and only
 * those in `filterable` filtered or sorted; every value travels as a typed parameter. NULL sorts lowest (SQL Server order).
 */
export function buildSelect(
  model: string, entity: string, readable: FieldDef[], req: Omit<MemberQuery, 'modelCode' | 'entityCode'>, scope: ScopeGroup[],
  filterable: FieldDef[] = readable,
): { text: string; params: Record<string, SqlParam>; count: string | null } {
  const table = `${schemaIdent(model)}.${ident(entity)}`;
  const byCode = new Map(readable.map((f) => [f.code, f]));
  const allowed = new Set(filterable.map((f) => f.code));
  const field = (code: string): FieldDef => {
    const f = byCode.get(code);
    if (!f) throw refuse(`Unknown or non-readable field: ${code}`);
    if (!allowed.has(code)) throw refuse(`Forbidden: field ${code}`);
    return f;
  };
  const bag = new ParamBag();
  const where: string[] = [];
  const sp = scopePredicate(scope, bag);
  if (sp) where.push(sp);

  if (req.search) {
    // A prefix uses the code and name indexes; a leading * asks for a match anywhere, which scans (E2b).
    const anywhere = req.search.startsWith('*');
    const term = anywhere ? req.search.slice(1) : req.search;
    const pattern = `${anywhere ? '%' : ''}${likeEscape(term)}%`;
    const text = SYSTEM_FIELDS[1];
    where.push(`([code] LIKE ${bag.add(text, pattern)} ESCAPE '\\' OR [name] LIKE ${bag.add(text, pattern)} ESCAPE '\\')`);
  }

  for (const flt of req.filters ?? []) {
    const f = field(flt.field);
    const col = ident(f.code);
    const op = flt.op;
    if (op === 'contains' || op === 'startsWith') {
      if (!LIKE_TYPES.has(f.type)) throw refuse(`Operator ${op} is not valid for field ${f.code}`);
      const pattern = `${op === 'contains' ? '%' : ''}${likeEscape(String(flt.value))}%`;
      where.push(`${col} LIKE ${bag.add({ ...f, type: 'text', length: null }, pattern)} ESCAPE '\\'`);
    } else if (op === 'isNull') {
      where.push(`${col} IS ${flt.value === false ? 'NOT ' : ''}NULL`);
    } else if (op === 'in') {
      const vs = Array.isArray(flt.value) ? flt.value : [];
      if (vs.length > MAX_IN) throw refuse(`Too many values in 'in' filter (max ${MAX_IN})`);
      where.push(vs.length ? `${col} IN (${vs.map((v) => bag.add(f, v)).join(', ')})` : '1 = 0');
    } else if (typeof op === 'string' && Object.hasOwn(COMPARE, op)) {
      if (flt.value === null && (op === 'eq' || op === 'ne')) where.push(`${col} IS ${op === 'ne' ? 'NOT ' : ''}NULL`);
      else where.push(`${col} ${COMPARE[op]} ${bag.add(f, flt.value)}`);
    } else {
      throw refuse(`Unknown operator: ${String(op)}`);
    }
  }

  // Same predicates, no cursor: the total is only asked for on the first page.
  const whereText = () => (where.length ? ` WHERE ${where.join(' AND ')}` : '');
  const count = req.after ? null : `SELECT COUNT_BIG(*) AS total FROM ${table}${whereText()}`;

  const order = [...(req.orderBy ?? []).map((o) => ({ f: field(o.field), desc: o.dir === 'desc' })), { f: SYSTEM_FIELDS[0], desc: false }];
  if (req.after) {
    const values = decodeCursor(req.after, order.length);
    const isEq = (i: number) => (values[i] === null ? `${ident(order[i].f.code)} IS NULL` : `${ident(order[i].f.code)} = ${bag.add(order[i].f, values[i])}`);
    // "after" on one column: NULL is the lowest value.
    const isAfter = (i: number): string | null => {
      const col = ident(order[i].f.code);
      const v = values[i];
      if (!order[i].desc) return v === null ? `${col} IS NOT NULL` : `${col} > ${bag.add(order[i].f, v)}`;
      return v === null ? null : `(${col} < ${bag.add(order[i].f, v)} OR ${col} IS NULL)`;
    };
    const disjuncts: string[] = [];
    order.forEach((_, i) => {
      const after = isAfter(i);
      if (after) disjuncts.push(`(${[...order.slice(0, i).map((__, j) => isEq(j)), after].join(' AND ')})`);
    });
    where.push(disjuncts.length ? `(${disjuncts.join(' OR ')})` : '1 = 0');
  }

  bag.params.top = { type: sql.Int, value: Math.min(Math.max(Math.floor(req.pageSize) || 1, 1), MAX_PAGE) };
  const text = `SELECT TOP (@top) ${selectList(readable)} FROM ${table}` +
    whereText() +
    // Table-qualified: a bare name would bind to the select-list alias, which is text for decimals.
    ` ORDER BY ${order.map((o) => `${table}.${ident(o.f.code)} ${o.desc ? 'DESC' : 'ASC'}`).join(', ')}`;
  return { text, params: bag.params, count };
}

/** Row-scope predicate shared by reads and writes; `null` means unrestricted. */
export function scopePredicate(scope: ScopeGroup[], bag: ParamBag): string | null {
  if (scope.length === 0) return '1 = 0';
  if (scope.some((g) => Object.keys(g).length === 0)) return null;
  return '(' + scope.map((g) =>
    '(' + Object.entries(g).map(([k, v]) => `${ident(k)} = ${bag.add(SCOPE_FIELD(k), v)}`).join(' AND ') + ')').join(' OR ') + ')';
}

/** Opaque keyset cursor for the last row of a page. */
export function cursorFor(row: Record<string, unknown>, orderBy: OrderBy[]): string {
  const v = (x: unknown) => (x instanceof Date ? x.toISOString() : x ?? null);
  return Buffer.from(JSON.stringify([...orderBy.map((o) => v(row[o.field])), v(row.id)])).toString('base64');
}

const SYSTEM_COLUMNS_DDL = `
  [id] uniqueidentifier NOT NULL DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
  [code] nvarchar(100) NOT NULL UNIQUE,
  [name] nvarchar(200) NULL,
  [status] nvarchar(20) NOT NULL DEFAULT 'draft'
    CHECK ([status] IN ('draft','active','inactive','blocked','retired')),
  [scope1] nvarchar(100) NULL, [scope2] nvarchar(100) NULL, [scope3] nvarchar(100) NULL,
  [version] int NOT NULL DEFAULT 1,
  [modifiedBy] nvarchar(254) NULL,
  [modifiedAt] datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()`;

/** Creates `[model].[entity]` with system columns inside the caller's transaction (constraints auto-named). */
export async function createEntityTable(tx: sql.Transaction, model: string, entity: string): Promise<void> {
  const schema = schemaIdent(model);
  const table = `${schema}.${ident(entity)}`;
  await tx.request().input('s', sql.NVarChar(128), model)
    // Owned by the executing (app) user, so it can create and alter its tables without db_owner.
    // On Fabric the app runs as the item owner, who is db_owner without a database principal: dbo.
    .query(`IF SCHEMA_ID(@s) IS NULL BEGIN
              DECLARE @o sysname = CASE WHEN EXISTS (SELECT 1 FROM sys.database_principals WHERE name = USER_NAME())
                THEN USER_NAME() ELSE N'dbo' END;
              DECLARE @q nvarchar(max) = N'CREATE SCHEMA ${schema} AUTHORIZATION ' + QUOTENAME(@o);
              EXEC(@q);
            END`).catch((e: { precedingErrors?: { message: string }[]; message: string }) => {
      throw new Error([...(e.precedingErrors ?? []).map((p) => p.message), e.message].join(' | '));
    });
  await tx.request().batch(`CREATE TABLE ${table} (${SYSTEM_COLUMNS_DDL});`);
  await tx.request().batch(`CREATE INDEX [IX_status] ON ${table} ([status]);`);
  for (const [name, column] of ENTITY_INDEXES) await tx.request().batch(`CREATE INDEX [${name}] ON ${table} ([${column}]);`);
}

/**
 * Adds an attribute column. Always added as NULL; `backfill` fills existing rows through a typed
 * parameter (no literals in DDL), then a mandatory column is made NOT NULL.
 */
export async function addColumn(tx: sql.Transaction, model: string, entity: string, f: FieldDef, backfill?: unknown): Promise<void> {
  const table = `${schemaIdent(model)}.${ident(entity)}`;
  const col = ident(f.code);
  const type = columnType(f);
  if (f.type === 'reference' && !f.reference) throw refuse(`Reference attribute ${f.code} needs a target entity`);
  await tx.request().batch(`ALTER TABLE ${table} ADD ${col} ${type} NULL;`);
  if (backfill !== undefined && backfill !== null) {
    const bag = new ParamBag();
    const ref = bag.add(f, backfill);
    await bindParams(tx.request(), bag.params).query(`UPDATE ${table} SET ${col} = ${ref} WHERE ${col} IS NULL`);
  }
  // NOT NULL before FK and index: SQL Server can't ALTER COLUMN a column an index depends on.
  if (f.mandatory) await tx.request().batch(`ALTER TABLE ${table} ALTER COLUMN ${col} ${type} NOT NULL;`);
  if (f.reference && f.type === 'reference') {
    const target = `${schemaIdent(f.reference.modelCode)}.${ident(f.reference.entityCode)}`;
    await tx.request().batch(`ALTER TABLE ${table} ADD FOREIGN KEY (${col}) REFERENCES ${target} ([code]);`);
    await tx.request().batch(`CREATE INDEX [IX_${f.code}] ON ${table} (${col});`); // code already passed ident()
  }
}

/**
 * Changes an existing attribute column to `f`'s type and the given nullability. A reference column's foreign key
 * and index depend on it, so they are dropped and recreated around the change.
 */
export async function alterColumn(tx: sql.Transaction, model: string, entity: string, f: FieldDef, notNull: boolean): Promise<void> {
  const table = `${schemaIdent(model)}.${ident(entity)}`;
  const col = ident(f.code);
  const isRef = f.type === 'reference' && !!f.reference;
  if (isRef) {
    await tx.request().input('t', sql.NVarChar(300), table).input('c', sql.NVarChar(64), f.code).query(`
      DECLARE @s nvarchar(max) = N'';
      SELECT @s += N'ALTER TABLE ' + @t + N' DROP CONSTRAINT ' + QUOTENAME(fk.name) + N';'
        FROM sys.foreign_keys fk JOIN sys.foreign_key_columns fc ON fc.constraint_object_id = fk.object_id
        WHERE fk.parent_object_id = OBJECT_ID(@t) AND COL_NAME(fc.parent_object_id, fc.parent_column_id) = @c;
      SELECT @s += N'DROP INDEX ' + QUOTENAME(i.name) + N' ON ' + @t + N';'
        FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
        WHERE i.object_id = OBJECT_ID(@t) AND i.is_primary_key = 0 AND i.is_unique_constraint = 0
          AND COL_NAME(ic.object_id, ic.column_id) = @c;
      EXEC sp_executesql @s;`);
  }
  await tx.request().batch(`ALTER TABLE ${table} ALTER COLUMN ${col} ${columnType(f)} ${notNull ? 'NOT NULL' : 'NULL'};`);
  if (isRef) {
    const target = `${schemaIdent(f.reference!.modelCode)}.${ident(f.reference!.entityCode)}`;
    await tx.request().batch(`ALTER TABLE ${table} ADD FOREIGN KEY (${col}) REFERENCES ${target} ([code]);`);
    await tx.request().batch(`CREATE INDEX [IX_${f.code}] ON ${table} (${col});`);
  }
}
