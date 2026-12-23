import { describe, expect, test } from 'vitest';
import { REQUEST_TIMEOUT_MS, RETIRE_AFTER_MS, localConfig, tokenConfig } from '../../functions/src/db.js';

describe('SQL timeouts', () => {
  test('both pools allow long statements', () => {
    expect(localConfig('Server=localhost,1433;Database=d;User Id=u;Password=p;Encrypt=true;TrustServerCertificate=true'))
      .toMatchObject({ server: 'localhost', port: 1433, database: 'd', user: 'u', password: 'p', requestTimeout: 230_000, pool: { max: 50 }, options: { encrypt: true, trustServerCertificate: true } });
    expect(tokenConfig('s', 'd', 't')).toMatchObject({ server: 's', database: 'd', requestTimeout: 230_000, pool: { max: 50 }, options: { encrypt: true } });
  });

  test('a replaced pool outlives its longest statement', () => {
    expect(RETIRE_AFTER_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS);
  });
});
