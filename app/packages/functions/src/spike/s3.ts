// SPIKE S3 (throwaway): grid read/save through Functions on s2b.Customer.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import { getPool, loadCaller, type Assignment, type SqlContext } from '../db.js';
import { buildSelect, cursorFor, scopePredicate, type QueryRequest, type ScopeGroup } from './query.js';

const udf = new UserDataFunctions();

const READABLE = ['id', 'code', 'name', 'status', 'scope1', 'txt01', 'txt02', 'txt03', 'txt04', 'txt05', 'num01', 'num02', 'int1', 'bool1'];
const EDITABLE = new Set(['name', 'txt01', 'txt02', 'txt03', 'txt04', 'txt05', 'num01', 'num02', 'int1', 'bool1']);

function stewardScope(assignments: Assignment[]): ScopeGroup[] {
  return assignments.filter((a) => a.role === 'steward').map((a) => {
    const g: ScopeGroup = {};
    if (a.scope1 !== null) g.scope1 = a.scope1;
    if (a.scope2 !== null) g.scope2 = a.scope2;
    if (a.scope3 !== null) g.scope3 = a.scope3;
    return g;
  });
}

udf.func(
  'spikeQuery',
  async (req: QueryRequest, ctx: SqlContext): Promise<{ rows: Record<string, unknown>[]; nextCursor: string | null }> => {
    const db = await getPool(ctx);
    const scope = stewardScope((await loadCaller(db, ctx.getClaims().email)).assignments);
    const q = buildSelect('s2b', 'Customer', READABLE, req, scope);
    const rq = db.request();
    for (const [k, v] of Object.entries(q.params)) rq.input(k, v);
    const rows = (await rq.query(q.text)).recordset as Record<string, unknown>[];
    const last = rows.at(-1);
    return { rows, nextCursor: last && rows.length === q.params.top ? cursorFor(last, req.orderBy) : null };
  },
  [],
);

udf.func(
  'spikeSaveBatch',
  async (rows: { code: string; values: Record<string, unknown> }[], ctx: SqlContext): Promise<{ saved: number }> => {
    if (rows.length > 500) throw new Error('At most 500 rows per batch');
    for (const r of rows) {
      for (const k of Object.keys(r.values)) if (!EDITABLE.has(k)) throw new Error(`Field not editable: ${k}`);
    }
    const db = await getPool(ctx);
    const caller = await loadCaller(db, ctx.getClaims().email);
    const scope = stewardScope(caller.assignments);
    const tx = new sql.Transaction(db);
    await tx.begin();
    let saved = 0;
    try {
      for (const r of rows) {
        const rq = tx.request();
        let n = 0;
        const p = (v: unknown) => { const k = `p${n++}`; rq.input(k, v); return `@${k}`; };
        const sets = Object.entries(r.values).map(([k, v]) => `[${k}] = ${p(v)}`);
        const sp = scopePredicate(scope, p);
        const res = await rq.query(
          `UPDATE s2b.Customer SET ${sets.join(', ')}, [version] = [version] + 1, [modifiedBy] = ${p(caller.email)}, [modifiedAt] = SYSUTCDATETIME()
           WHERE [code] = ${p(r.code)}${sp ? ` AND ${sp}` : ''}`,
        );
        saved += res.rowsAffected[0] ?? 0;
      }
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }
    return { saved };
  },
  [],
);
