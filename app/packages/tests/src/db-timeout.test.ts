import { describe, expect, test, vi } from 'vitest';
import { REQUEST_TIMEOUT_MS, RETIRE_AFTER_MS, localConfig, tokenConfig } from '../../functions/src/db.js';

describe('SQL timeouts', () => {
  test('both pools allow long statements', () => {
    expect(localConfig('Server=localhost,1433;Database=d;User Id=u;Password=p;Encrypt=true;TrustServerCertificate=true'))
      .toMatchObject({ server: 'localhost', port: 1433, database: 'd', user: 'u', password: 'p', requestTimeout: 230_000, pool: { max: 50 }, options: { encrypt: true, trustServerCertificate: true } });
    expect(tokenConfig('s', 'd', 't')).toMatchObject({ server: 's', database: 'd', requestTimeout: 230_000, pool: { max: 50 }, options: { encrypt: true } });
  });

  test('the driver works on a host without Promise.withResolvers (Node 20)', async () => {
    const P = Promise as unknown as { withResolvers?: () => { promise: Promise<number>; resolve: (n: number) => void } };
    const native = P.withResolvers;
    delete P.withResolvers;
    try {
      vi.resetModules();
      await import('../../functions/src/db.js');
      const { promise, resolve } = P.withResolvers!();
      resolve(1);
      expect(await promise).toBe(1);
    } finally {
      P.withResolvers = native;
    }
  });

  test('a replaced pool outlives its longest statement', () => {
    expect(RETIRE_AFTER_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS);
  });
});
