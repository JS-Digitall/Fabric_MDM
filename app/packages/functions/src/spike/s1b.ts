// SPIKE S1b (throwaway): a scoped write that only a Function can perform.
import sql from 'mssql';
import { UserDataFunctions } from '@microsoft/fabric-user-data-functions';
import { getPool, loadCaller, type SqlContext } from '../db.js';

const udf = new UserDataFunctions();

udf.func(
  'spikeS1bSave',
  async (code: string, name: string, scope1: string, ctx: SqlContext): Promise<{ ok: boolean; error?: string }> => {
    const db = await getPool(ctx);
    const caller = await loadCaller(db, ctx.getClaims().email);
    const allowed = caller.assignments.some(
      (a) => a.role === 'steward' && (a.scope1 === null || a.scope1 === scope1),
    );
    if (!allowed) return { ok: false, error: 'not entitled' };
    await db.request()
      .input('code', sql.NVarChar(100), code)
      .input('name', sql.NVarChar(200), name)
      .input('scope1', sql.NVarChar(100), scope1)
      .query('INSERT spike.Customer (code, name, scope1) VALUES (@code, @name, @scope1)');
    return { ok: true };
  },
  [],
);
