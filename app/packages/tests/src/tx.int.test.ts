import { describe, expect, test } from 'vitest';
import { inTx, ok } from '../../functions/src/mdm/member-core.js';
import { sqlApp } from './sql.js';

describe('inTx', () => {
  test('a deadlock victim gets the retry message', async () => {
    const r = await inTx(await sqlApp(), async () => { throw Object.assign(new Error('deadlock'), { number: 1205 }); });
    expect(r).toMatchObject({ ok: false, errors: [{ field: null, code: 'invalid', message: 'Could not be saved, try again' }] });
  });

  test('an aborted transaction keeps its own error', async () => {
    await expect(inTx(await sqlApp(), async (tx) => {
      await tx.request().query("SET XACT_ABORT ON; SELECT CAST('x' AS int) AS n");
      return ok(1);
    })).rejects.toThrow(/Conversion failed/);
  });
});
