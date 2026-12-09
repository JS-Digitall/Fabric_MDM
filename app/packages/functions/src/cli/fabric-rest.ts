// Minimal Fabric REST helpers for the setup script (no SDK dependency).
const API = 'https://api.fabric.microsoft.com/v1';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ItemKind = 'sqlDatabases' | 'lakehouses';
export type SetupArgs = { workspaceId: string; shortcut: boolean };

export function parseArgs(argv: string[]): SetupArgs {
  let workspaceId: string | undefined;
  let shortcut = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--workspace-id' && argv[i + 1]) workspaceId = argv[++i];
    else if (argv[i] === '--shortcut') shortcut = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!workspaceId || !GUID.test(workspaceId)) throw new Error('--workspace-id <GUID> is required');
  return { workspaceId, shortcut };
}

/** Fabric API token from the Rayfin CLI's cached sign-in (never prompts). */
export async function fabricToken(): Promise<string> {
  if (process.env.FABRIC_TOKEN) return process.env.FABRIC_TOKEN;
  // The CLI's auth module is internal; resolve it from the installed package.
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  const pkg = createRequire(import.meta.url).resolve('@microsoft/rayfin-cli/package.json');
  const auth = (await import(pathToFileURL(pkg.replace(/package\.json$/, 'dist/auth/index.js')).href)) as {
    ensureAuthenticated(scopes?: string[], o?: { silent: boolean }): Promise<{ accessToken?: string; token?: string }>;
  };
  const t = await auth.ensureAuthenticated(undefined, { silent: true });
  const tok = t.accessToken ?? t.token;
  if (!tok) throw new Error('No cached Rayfin sign-in; run `npx rayfin login` first');
  return tok;
}

async function call(token: string, url: string, init: RequestInit, f: typeof fetch): Promise<Response> {
  const r = await f(url, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
  if (r.status >= 400) throw new Error(`${init.method ?? 'GET'} ${url} → ${r.status}: ${(await r.text()).slice(0, 500)}`);
  return r;
}

export async function getItem<T = Record<string, unknown>>(token: string, workspaceId: string, kind: ItemKind, id: string, f: typeof fetch = fetch): Promise<T> {
  return (await (await call(token, `${API}/workspaces/${workspaceId}/${kind}/${id}`, {}, f)).json()) as T;
}

async function find(token: string, workspaceId: string, kind: ItemKind, name: string, f: typeof fetch): Promise<string | undefined> {
  const r = (await (await call(token, `${API}/workspaces/${workspaceId}/${kind}`, {}, f)).json()) as { value: Array<{ id: string; displayName: string }> };
  return r.value.find((i) => i.displayName === name)?.id;
}

async function waitFor(token: string, location: string, f: typeof fetch): Promise<void> {
  for (let i = 0; i < 120; i++) {
    const r = await call(token, location, {}, f);
    const delay = Number(r.headers.get('Retry-After') ?? 5);
    const s = (await r.json()) as { status: string; error?: { message?: string } };
    if (s.status === 'Succeeded') return;
    if (s.status === 'Failed' || s.status === 'Undefined') throw new Error(`Fabric operation failed: ${s.error?.message ?? s.status}`);
    if (delay > 0) await new Promise((res) => setTimeout(res, delay * 1000));
  }
  throw new Error(`Fabric operation timed out: ${location}`);
}

/** Idempotent: returns the item named `name`, creating it when missing. */
export async function findOrCreate(
  token: string, workspaceId: string, kind: ItemKind, name: string,
  body: Record<string, unknown> = {}, f: typeof fetch = fetch,
): Promise<{ id: string; created: boolean }> {
  const existing = await find(token, workspaceId, kind, name, f);
  if (existing) return { id: existing, created: false };
  const r = await call(token, `${API}/workspaces/${workspaceId}/${kind}`, { method: 'POST', body: JSON.stringify({ displayName: name, ...body }) }, f);
  if (r.status === 201) return { id: ((await r.json()) as { id: string }).id, created: true };
  const location = r.headers.get('Location');
  if (!location) throw new Error(`Fabric create ${kind}/${name}: 202 without Location`);
  await waitFor(token, location, f);
  const id = await find(token, workspaceId, kind, name, f);
  if (!id) throw new Error(`Fabric create ${kind}/${name} succeeded but the item is not listed`);
  return { id, created: true };
}

export type Shortcut = { name: string; path: string; target: { oneLake: { workspaceId: string; itemId: string; path: string } } };
type Part = { path: string; payload: string; payloadType: string };
type DefShortcut = { name: string; path: string };

/**
 * Idempotent: adds the OneLake shortcut to the item's definition when missing, keeping every other shortcut.
 * Goes through get/updateDefinition (Item.ReadWrite.All) because the shortcuts API needs OneLake scopes
 * the Rayfin CLI sign-in does not carry.
 */
export async function ensureShortcut(
  token: string, workspaceId: string, itemId: string, shortcut: Shortcut, f: typeof fetch = fetch,
): Promise<{ created: boolean }> {
  const base = `${API}/workspaces/${workspaceId}/items/${itemId}`;
  let r = await call(token, `${base}/getDefinition`, { method: 'POST' }, f);
  if (r.status === 202) {
    const location = r.headers.get('Location');
    if (!location) throw new Error('getDefinition: 202 without Location');
    await waitFor(token, location, f);
    r = await call(token, `${location}/result`, {}, f);
  }
  const parts = ((await r.json()) as { definition: { parts: Part[] } }).definition.parts.filter((p) => p.path !== '.platform');
  const part = parts.find((p) => p.path === 'shortcuts.metadata.json');
  const existing = part ? (JSON.parse(Buffer.from(part.payload, 'base64').toString('utf8')) as DefShortcut[]) : [];
  const path = `/${shortcut.path.replace(/^\/+/, '')}`;
  if (existing.some((s) => s.name === shortcut.name && `/${s.path.replace(/^\/+/, '')}` === path)) return { created: false };
  const payload = Buffer.from(JSON.stringify([...existing, { name: shortcut.name, path, target: { type: 'OneLake', oneLake: shortcut.target.oneLake } }])).toString('base64');
  const next = part ? parts.map((p) => (p === part ? { ...p, payload } : p)) : [...parts, { path: 'shortcuts.metadata.json', payload, payloadType: 'InlineBase64' }];
  r = await call(token, `${base}/updateDefinition`, { method: 'POST', body: JSON.stringify({ definition: { parts: next } }) }, f);
  if (r.status === 202) {
    const location = r.headers.get('Location');
    if (!location) throw new Error('updateDefinition: 202 without Location');
    await waitFor(token, location, f);
  }
  return { created: true };
}