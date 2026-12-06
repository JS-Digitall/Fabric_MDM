import { API_URL } from './config.js';

export default async function setup(): Promise<void> {
  try {
    await fetch(`${API_URL}/rayfin.config.json`, { signal: AbortSignal.timeout(3000) });
  } catch {
    throw new Error(
      `rayfin-local backend not reachable on ${API_URL} — start it with: rayfin-local serve -C app --reset`,
    );
  }
}
