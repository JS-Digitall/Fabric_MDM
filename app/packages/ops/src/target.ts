// Where the ops CLI and the Fabric test suite connect: a deployed app, signed in with an Entra token (B-24/25).
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserSession } from '@microsoft/rayfin-auth';
import { signInWithEntraToken } from '@microsoft/rayfin-auth-provider-fabric';
import { RayfinClient } from '@microsoft/rayfin-client';
import { functionsService } from '@microsoft/rayfin-functions';
import type { MdmFunctionsSchema } from '@rayfin-app/shared';

const POWERBI_SCOPE = 'https://analysis.windows.net/powerbi/api/Item.Execute.All';
/** Written by `rayfin up`; the same depth from src/ and dist/. */
export const DEPLOYMENTS = fileURLToPath(new URL('../../../rayfin/.deployments.json', import.meta.url));

export interface FabricTarget { apiUrl: string; publishableKey: string }

type Deployment = { fabricApiUrl?: string; publishableKey?: string; fabricWorkspaceId?: string };
type Deployments = { deployments?: Record<string, Deployment>; active?: string };

function deployment(name?: string): Deployment | undefined {
  if (!existsSync(DEPLOYMENTS)) return undefined;
  const raw = JSON.parse(readFileSync(DEPLOYMENTS, 'utf8')) as Deployments;
  const key = name ?? raw.active;
  return key ? raw.deployments?.[key] : undefined;
}

/** The deployed backend: env first, else the named (or active) entry in rayfin/.deployments.json. */
export function fabricTarget(name?: string): FabricTarget | null {
  const apiUrl = process.env.MDM_FABRIC_API_URL;
  const publishableKey = process.env.MDM_FABRIC_PUBLISHABLE_KEY;
  if (apiUrl && publishableKey && !name) return { apiUrl, publishableKey };
  const d = deployment(name);
  return d?.fabricApiUrl && d.publishableKey ? { apiUrl: d.fabricApiUrl, publishableKey: d.publishableKey } : null;
}

export function fabricWorkspaceId(name?: string): string | undefined {
  return process.env.MDM_FABRIC_WORKSPACE_ID ?? deployment(name)?.fabricWorkspaceId;
}

/** `MDM_ENTRA_TOKEN` (schedulers), else the Rayfin CLI's cached sign-in. */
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
    services: { functions: functionsService<MdmFunctionsSchema>() },
  });
}

export type FabricClient = ReturnType<typeof createClient>;

export async function signInDeployment(name?: string): Promise<FabricClient> {
  const t = fabricTarget(name);
  if (!t) throw new Error(name ? `No deployment '${name}' in rayfin/.deployments.json` : 'No Fabric target; run rayfin up or set MDM_FABRIC_API_URL / MDM_FABRIC_PUBLISHABLE_KEY');
  const client = createClient(t);
  await signInWithEntraToken(client.auth, { entraToken: await entraToken() });
  return client;
}
