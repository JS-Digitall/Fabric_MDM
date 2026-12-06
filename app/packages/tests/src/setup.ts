import { applyAppGrants } from '../../functions/src/app-grants.js';
import { migrate } from '../../functions/src/migrate.js';
import { API_URL } from './config.js';
import { resetDb } from './db.js';
import { APP_USER, sqlAdmin } from './sql.js';

async function backendReachable(): Promise<boolean> {
  try {
    const r = await fetch(`${API_URL}/rayfin.config.json`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return false;
    const body = (await r.json()) as { publishableKey?: unknown };
    return typeof body.publishableKey === 'string';
  } catch {
    return false;
  }
}

export default async function setup(): Promise<() => Promise<void>> {
  if (!(await backendReachable())) {
    throw new Error(
      `rayfin-local backend not reachable on ${API_URL} — start it with: rayfin-local serve -C app --reset`,
    );
  }
  await resetDb();
  await migrate(await sqlAdmin());
  await applyAppGrants(await sqlAdmin(), APP_USER);
  return async () => { await (await sqlAdmin()).close(); };
}
