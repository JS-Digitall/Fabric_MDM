import { expect, test } from 'vitest';
import { getPool } from '../../functions/src/db.js';
import './sql.js'; // loads .env.local

// The driver's default is 15 s.
test('a 16 second statement finishes', async () => {
  const db = await getPool({ getSecret: () => process.env.MDM_SQL_CONNECTION } as never);
  try {
    expect((await db.request().query(`WAITFOR DELAY '00:00:16'; SELECT 1 AS n`)).recordset).toEqual([{ n: 1 }]);
  } finally {
    await db.close();
  }
}, 30_000);
