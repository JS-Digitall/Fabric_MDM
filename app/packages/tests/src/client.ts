import { browserSession } from '@microsoft/rayfin-auth';
import { RayfinClient } from '@microsoft/rayfin-client';
import { dataService } from '@microsoft/rayfin-data';
import { functionsService } from '@microsoft/rayfin-functions';
import type { AppFunctionsSchema } from '../../functions/src/types.js';
import type { UniversalAppSchema } from '@rayfin-app/shared';
import { API_URL, DEFAULT_PASSWORD } from './config.js';

export { API_URL } from './config.js';

let publishableKey: Promise<string> | undefined;

// rayfin-local serves the same runtime config the frontend reads.
function getPublishableKey(): Promise<string> {
  publishableKey ??= fetch(`${API_URL}/rayfin.config.json`)
    .then((r) => r.json() as Promise<{ publishableKey: string }>)
    .then((c) => c.publishableKey);
  return publishableKey;
}

function createClient(key: string) {
  return RayfinClient.create({
    baseUrl: API_URL,
    publishableKey: key,
    auth: browserSession({ storage: false }),
    services: {
      data: dataService<UniversalAppSchema>(),
      functions: functionsService<AppFunctionsSchema>(),
    },
  });
}

export type TestClient = ReturnType<typeof createClient>;

/** Fresh memory-only client signed in as `email`; rayfin-local creates unknown users on first sign-in. */
export async function signInAs(email: string, password = DEFAULT_PASSWORD): Promise<TestClient> {
  const client = createClient(await getPublishableKey());
  await client.auth.signIn({ email, password });
  return client;
}

export async function userId(client: TestClient): Promise<string> {
  return (await client.auth.getClaims()).sub;
}
