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

type Deployment = { apiUrl?: string; backendUrl?: string; publishableKey?: string; active?: boolean };

/** The deployed backend: env first, else the active entry rayfin up wrote to rayfin/.deployments.json. */
export function fabricTarget(): FabricTarget | null {
  const apiUrl = process.env.MDM_FABRIC_API_URL;
  const publishableKey = process.env.MDM_FABRIC_PUBLISHABLE_KEY;
  if (apiUrl && publishableKey) return { apiUrl, publishableKey };
  if (!existsSync(DEPLOYMENTS)) return null;
  const raw = JSON.parse(readFileSync(DEPLOYMENTS, 'utf8')) as unknown;
  const list: Deployment[] = Array.isArray(raw) ? raw : Object.values((raw as { deployments?: unknown }).deployments ?? raw ?? {}) as Deployment[];
  const d = list.find((x) => x.active) ?? list.at(-1);
  const url = d?.apiUrl ?? d?.backendUrl;
  return url && d?.publishableKey ? { apiUrl: url, publishableKey: d.publishableKey } : null;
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
