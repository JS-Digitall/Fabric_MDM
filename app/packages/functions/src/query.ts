// Runtime DDL from metadata + typed filter -> parameterized SQL (kept from spike S2b).
import type sql from 'mssql';

export interface AttrDef {
  code: string;
  type: 'text' | 'int' | 'decimal' | 'date' | 'bool';
  length?: number;
  precision?: number;
  scale?: number;
  mandatory: boolean;
}

export type Op = 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge' | 'contains' | 'startsWith' | 'in' | 'isNull';

export interface QueryRequest {
  filters: { field: string; op: Op; value?: unknown }[];
  orderBy: { field: string; dir: 'asc' | 'desc' }[];
  pageSize: number;
  after?: string;
}

/** One assignment's row scope; groups are OR'ed, keys inside a group AND'ed. `{}` = unrestricted. */
export type ScopeGroup = Partial<Record<'scope1' | 'scope2' | 'scope3', string>>;

const IDENT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const MAX_PAGE = 500;

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Invalid identifier: ${name}`);
  return `[${name}]`;
}

// Model codes become SQL schemas; these hold system objects and must never be reachable.
const RESERVED_SCHEMAS = new Set(['mdm', 'dbo', 'sys', 'guest', 'information_schema']);

function schemaIdent(model: string): string {
  if (RESERVED_SCHEMAS.has(model.toLowerCase())) throw new Error(`Reserved schema name: ${model}`);
  return ident(model);
}

const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

// AttrDef arrives as JSON metadata, so every number spliced into DDL is checked at runtime.
function columnType(a: AttrDef): string {
  switch (a.type) {
    case 'text': {
      const len = a.length ?? 255;
      if (!isInt(len, 1, Number.MAX_SAFE_INTEGER)) throw new Error(`Invalid text length for ${a.code}`);
      return len > 4000 ? 'nvarchar(max)' : `nvarchar(${len})`;
    }
    case 'int': return 'int';
    case 'decimal': {
      const prec = a.precision ?? 18, scale = a.scale ?? 2;
      if (!isInt(prec, 1, 38) || !isInt(scale, 0, prec)) throw new Error(`Invalid decimal precision/scale for ${a.code}`);
      return `decimal(${prec},${scale})`;
    }
    // ms precision: mssql returns JS Dates (ms), so finer values would break keyset cursors.
    case 'date': return 'datetime2(3)';
    case 'bool': return 'bit';
    default: throw new Error(`Unknown attribute type for ${a.code}: ${String(a.type)}`);
  }
}

const SYSTEM_COLUMNS = `
  [id] uniqueidentifier NOT NULL CONSTRAINT DF_id DEFAULT NEWSEQUENTIALID() PRIMARY KEY,
  [code] nvarchar(100) NOT NULL UNIQUE,
  [name] nvarchar(200) NULL,
  [status] nvarchar(20) NOT NULL DEFAULT 'draft'
    CHECK ([status] IN ('draft','active','inactive','blocked','retired')),
  [scope1] nvarchar(100) NULL, [scope2] nvarchar(100) NULL, [scope3] nvarchar(100) NULL,
  [version] int NOT NULL DEFAULT 1,
  [modifiedBy] nvarchar(254) NULL,
  [modifiedAt] datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()`;

export async function createEntityTable(db: sql.ConnectionPool, model: string, entity: string, attrs: AttrDef[]): Promise<void> {
  const schema = schemaIdent(model);
  const cols = attrs.map((a) => `${ident(a.code)} ${columnType(a)} ${a.mandatory ? 'NOT NULL' : 'NULL'}`);
  // Constraint names must be unique per schema, so the id default is named after the table.
  const system = SYSTEM_COLUMNS.replace('DF_id', ident(`DF_${model}_${entity}_id`));
  await db.batch(`IF SCHEMA_ID(N'${model}') IS NULL EXEC(N'CREATE SCHEMA ${schema}');`);
  await db.batch(`CREATE TABLE ${schema}.${ident(entity)} (${system}${cols.length ? ',\n' + cols.join(',\n') : ''});`);
}

export async function addAttribute(db: sql.ConnectionPool, model: string, entity: string, attr: AttrDef): Promise<void> {
  const table = `${schemaIdent(model)}.${ident(entity)}`;
  if (attr.mandatory) {
    const r = await db.request().query(`SELECT TOP (1) 1 AS x FROM ${table}`);
    if (r.recordset.length) throw new Error(`Cannot add mandatory attribute ${attr.code} to a table that already has rows`);
  }
  await db.batch(`ALTER TABLE ${table} ADD ${ident(attr.code)} ${columnType(attr)} ${attr.mandatory ? 'NOT NULL' : 'NULL'};`);
}

const OPS: Record<Exclude<Op, 'contains' | 'startsWith' | 'in' | 'isNull'>, string> = {
  eq: '=', ne: '<>', lt: '<', le: '<=', gt: '>', ge: '>=',
};

const likeEscape = (v: string) => v.replace(/[\\%_[]/g, (c) => `\\${c}`);

/**
 * Builds a parameterized keyset-paged SELECT. Only fields in `readable` can be selected,
 * filtered or sorted; every value travels as a parameter.
 * shortcut: keyset paging assumes non-NULL sort columns; NULL-safe seek predicates come in phase 1.
 */
export function buildSelect(
  model: string, entity: string, readable: string[], req: QueryRequest, scope: ScopeGroup[],
): { text: string; params: Record<string, unknown> } {
  const table = `${schemaIdent(model)}.${ident(entity)}`;
  const allowed = new Set(readable);
  const field = (f: string) => {
    if (!allowed.has(f)) throw new Error(`Unknown or non-readable field: ${f}`);
    return ident(f);
  };
  const params: Record<string, unknown> = {};
  let n = 0;
  const p = (v: unknown) => { const k = `p${n++}`; params[k] = v; return `@${k}`; };

  const where: string[] = [];
  const sp = scopePredicate(scope, p);
  if (sp) where.push(sp);

  for (const f of req.filters) {
    const col = field(f.field);
    switch (f.op) {
      case 'contains': where.push(`${col} LIKE ${p(`%${likeEscape(String(f.value))}%`)} ESCAPE '\\'`); break;
      case 'startsWith': where.push(`${col} LIKE ${p(`${likeEscape(String(f.value))}%`)} ESCAPE '\\'`); break;
      case 'isNull': where.push(`${col} IS ${f.value === false ? 'NOT ' : ''}NULL`); break;
      case 'in': {
        const vs = Array.isArray(f.value) ? f.value : [];
        where.push(vs.length ? `${col} IN (${vs.map(p).join(', ')})` : '1 = 0');
        break;
      }
      default: {
        const op = OPS[f.op];
        if (!op) throw new Error(`Unknown operator: ${String(f.op)}`);
        where.push(`${col} ${op} ${p(f.value)}`);
      }
    }
  }

  const order = [...req.orderBy.map((o) => ({ col: field(o.field), dir: o.dir === 'desc' ? 'desc' : 'asc' })), { col: '[id]', dir: 'asc' }];
  if (req.after) {
    const values = JSON.parse(Buffer.from(req.after, 'base64').toString('utf8')) as unknown[];
    if (values.length !== order.length) throw new Error('Cursor does not match orderBy');
    const seek = order.map((o, i) => {
      const eqs = order.slice(0, i).map((e, j) => `${e.col} = ${p(values[j])}`);
      return '(' + [...eqs, `${o.col} ${o.dir === 'asc' ? '>' : '<'} ${p(values[i])}`].join(' AND ') + ')';
    });
    where.push('(' + seek.join(' OR ') + ')');
  }

  params.top = Math.min(Math.max(Math.floor(req.pageSize) || 1, 1), MAX_PAGE);
  const cols = readable.map(field).join(', ');
  const text = `SELECT TOP (@top) ${cols} FROM ${table}` +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    ` ORDER BY ${order.map((o) => `${o.col} ${o.dir.toUpperCase()}`).join(', ')}`;
  return { text, params };
}

/** Row-scope predicate shared by reads and writes; `null` means unrestricted. */
export function scopePredicate(scope: ScopeGroup[], p: (v: unknown) => string): string | null {
  if (scope.length === 0) return '1 = 0';
  if (scope.some((g) => Object.keys(g).length === 0)) return null;
  return '(' + scope.map((g) =>
    '(' + Object.entries(g).map(([k, v]) => `${ident(k)} = ${p(v)}`).join(' AND ') + ')').join(' OR ') + ')';
}

/** Opaque keyset cursor for the last row of a page. */
export function cursorFor(row: Record<string, unknown>, orderBy: QueryRequest['orderBy']): string {
  return Buffer.from(JSON.stringify([...orderBy.map((o) => row[o.field]), row.id])).toString('base64');
}
