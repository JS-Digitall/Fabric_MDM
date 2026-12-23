import sql from 'mssql';
import { describe, expect, test } from 'vitest';
import { inTx, ok } from '../../functions/src/mdm/member-core.js';
import { signInAs } from './client.js';
import { grant, uniqueCode } from './db.js';
import { sqlAdmin, sqlApp } from './sql.js';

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

test('a designer action that loses a deadlock is refused, not reported as saved', async () => {
  const m = uniqueCode('dl');
  await grant('admin@example.com', 'administrator');
  const admin = await signInAs('admin@example.com');
  expect(await admin.functions.createModel.invoke({ input: { code: m, name: m } })).toMatchObject({ ok: true });
  expect(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'E', name: 'E', isReference: false } })).toMatchObject({ ok: true });
  const db = await sqlAdmin();
  const row = 'FROM mdm.Entity e WITH (NOLOCK) JOIN mdm.Model m WITH (NOLOCK) ON m.id = e.modelId WHERE m.code = @m';
  const mode = async () => (await db.request().input('m', sql.NVarChar(64), m).query<{ editMode: string }>(`SELECT e.editMode ${row}`)).recordset[0].editMode;
  const { id } = (await db.request().input('m', sql.NVarChar(64), m).query<{ id: string }>(`SELECT e.id ${row}`)).recordset[0];

  const tx = new sql.Transaction(db);
  await tx.begin();
  let call: Promise<unknown>;
  try {
    await tx.request().batch('SET DEADLOCK_PRIORITY HIGH');
    await tx.request().query('SELECT TOP 1 1 AS x FROM mdm.SecurityLog WITH (TABLOCKX, HOLDLOCK)');
    call = admin.functions.setEditMode.invoke({ input: { modelCode: m, entityCode: 'E', editMode: 'approval' } });
    call.catch(() => undefined); // checked below
    // Uncommitted 'approval' means that the Function holds the entity row and goes for the log next.
    for (const end = Date.now() + 10_000; await mode() !== 'approval'; await new Promise((r) => setTimeout(r, 50))) {
      if (Date.now() > end) throw new Error('setEditMode never reached the entity row');
    }
    await tx.request().input('id', sql.UniqueIdentifier, id).query('UPDATE mdm.Entity SET editMode = editMode WHERE id = @id');
  } finally {
    await tx.request().batch('SET DEADLOCK_PRIORITY NORMAL').catch(() => undefined);
    await tx.rollback();
  }
  expect(await call).toMatchObject({ ok: false, errors: [{ field: null, code: 'invalid', message: 'Could not be saved, try again' }] });
  expect(await mode()).toBe('direct');
});
