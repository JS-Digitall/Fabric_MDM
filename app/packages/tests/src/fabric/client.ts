import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserSession } from '@microsoft/rayfin-auth';
import { signInWithEntraToken } from '@microsoft/rayfin-auth-provider-fabric';
import { RayfinClient } from '@microsoft/rayfin-client';
import { dataService } from '@microsoft/rayfin-data';
import { functionsService } from '@microsoft/rayfin-functions';
import type { MdmFunctionsSchema, UniversalAppSchema } from '@rayfin-app/shared';

const POWERBI_SCOPE = 'https://analysis.windows.net/powerbi/api/Item.Execute.All';
const DEPLOYMENTS = fileURLToPath(new URL('../../../../rayfin/.deployments.json', import.meta.url));

export interface FabricTarget { apiUrl: string; publishableKey: string }

type Deployment = { fabricApiUrl?: string; publishableKey?: string };
type Deployments = { deployments?: Record<string, Deployment>; active?: string };

/** The deployed backend: env first, else the active entry rayfin up wrote to rayfin/.deployments.json. */
export function fabricTarget(): FabricTarget | null {
  const apiUrl = process.env.MDM_FABRIC_API_URL;
  const publishableKey = process.env.MDM_FABRIC_PUBLISHABLE_KEY;
  if (apiUrl && publishableKey) return { apiUrl, publishableKey };
  if (!existsSync(DEPLOYMENTS)) return null;
  const raw = JSON.parse(readFileSync(DEPLOYMENTS, 'utf8')) as Deployments;
  const d = raw.active ? raw.deployments?.[raw.active] : undefined;
  return d?.fabricApiUrl && d.publishableKey ? { apiUrl: d.fabricApiUrl, publishableKey: d.publishableKey } : null;
}

export const fabricEnabled = fabricTarget() !== null;

async function entraToken(): Promise<string> {
  if (process.env.MDM_ENTRA_TOKEN) return process.env.MDM_ENTRA_TOKEN;
  const pkg = createRequire(import.meta.url).resolve('@microsoft/rayfin-cli/package.json');
  const auth = (await import(pathToFileURL(pkg.replace(/package\.json$/, 'dist/auth/index.js')).href)) as {
    ensureAuthenticated(scopes?: string[], o?: { silent: boolean }): Promise<{ accessToken?: string; token?: string }>;
  };
  const t = await auth.ensureAuthenticated([POWERBI_SCOPE], { silent: true });
  const tok = t.accessToken ?? t.token;
  if (!tok) throw new Error('No cached Entra token; set MDM_ENTRA_TOKEN or sign in with the Rayfin CLI');
  return tok;
}

function createClient(t: FabricTarget) {
  return RayfinClient.create({
    baseUrl: t.apiUrl,
    publishableKey: t.publishableKey,
    auth: browserSession({ storage: false }),
    services: { data: dataService<UniversalAppSchema>(), functions: functionsService<MdmFunctionsSchema>() },
  });
}

export type FabricClient = ReturnType<typeof createClient>;

/** Signs in to the deployed app through the Entra token exchange (B-24/25). */
export async function signInFabric(): Promise<FabricClient> {
  const t = fabricTarget();
  if (!t) throw new Error('No Fabric target; set MDM_FABRIC_API_URL / MDM_FABRIC_PUBLISHABLE_KEY');
  const client = createClient(t);
  await signInWithEntraToken(client.auth, { entraToken: await entraToken() });
  return client;
}

type Deployed = { fabricWorkspaceId?: string };
const API = 'https://api.fabric.microsoft.com/v1';

/**
 * Tables the Lakehouse SQL endpoint sees after a metadata sync (names like `mdm_pub.<model>_<entity>`).
 * The Lakehouse table API refuses schema-enabled lakehouses, and OneLake DFS needs a storage scope the
 * Rayfin sign-in lacks, so this asks the SQL endpoint (Item.ReadWrite.All).
 */
export async function lakehouseTables(lakehouse = 'mdm_publication'): Promise<string[]> {
  const raw = JSON.parse(readFileSync(DEPLOYMENTS, 'utf8')) as { deployments?: Record<string, Deployed>; active?: string };
  const ws = process.env.MDM_FABRIC_WORKSPACE_ID ?? (raw.active ? raw.deployments?.[raw.active]?.fabricWorkspaceId : undefined);
  if (!ws) throw new Error('No Fabric workspace; set MDM_FABRIC_WORKSPACE_ID');
  const { fabricToken } = await import('../../../functions/src/cli/fabric-rest.js');
  const headers = { Authorization: `Bearer ${await fabricToken()}`, 'Content-Type': 'application/json' };
  const get = async <T>(url: string, init: RequestInit = {}): Promise<Response & { body_: T }> => {
    const r = await fetch(url, { ...init, headers });
    if (r.status >= 400) throw new Error(`${init.method ?? 'GET'} ${url} → ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return Object.assign(r, { body_: (r.status === 202 ? undefined : await r.json()) as T });
  };
  const list = await get<{ value: Array<{ id: string; displayName: string; properties?: { sqlEndpointProperties?: { id: string } } }> }>(`${API}/workspaces/${ws}/lakehouses`);
  const se = list.body_.value.find((l) => l.displayName === lakehouse)?.properties?.sqlEndpointProperties?.id;
  if (!se) throw new Error(`Lakehouse '${lakehouse}' or its SQL endpoint not found`);
  let r = await get<{ value: Array<{ tableName: string }> }>(`${API}/workspaces/${ws}/sqlEndpoints/${se}/refreshMetadata`, { method: 'POST', body: '{}' });
  if (r.status === 202) {
    const location = r.headers.get('Location')!;
    for (let i = 0; i < 60; i++) {
      await new Promise((res) => setTimeout(res, 5000));
      const s = await get<{ status: string }>(location);
      if (s.body_.status === 'Succeeded') break;
      if (s.body_.status === 'Failed') throw new Error('refreshMetadata failed');
    }
    r = await get(`${location}/result`);
  }
  return r.body_.value.map((t) => t.tableName);
}
