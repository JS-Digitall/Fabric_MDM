import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const cli = fileURLToPath(new URL('../../functions/src/cli/migrate.ts', import.meta.url));

test('--app-user without an owner connection is refused before connecting', () => {
  const env: NodeJS.ProcessEnv = { ...process.env, MDM_SQL_CONNECTION: 'Server=127.0.0.1,1;Database=x;User Id=a;Password=b;Connect Timeout=2' };
  delete env.MDM_SQL_ADMIN_CONNECTION;
  const r = spawnSync(process.execPath, ['--import', 'tsx', cli, '--app-user', 'mdm_app'], { env, encoding: 'utf8' });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain('--app-user needs MDM_SQL_ADMIN_CONNECTION (an owner login); see docs/dev-setup.md');
});
