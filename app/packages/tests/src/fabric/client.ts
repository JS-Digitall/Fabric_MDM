import { fabricTarget, fabricWorkspaceId, signInDeployment, type FabricClient } from '../../../ops/src/target.js';

export { fabricTarget, type FabricClient, type FabricTarget } from '../../../ops/src/target.js';

export const fabricEnabled = fabricTarget() !== null;

/** Signs in to the deployed app through the Entra token exchange (B-24/25). */
export const signInFabric = (): Promise<FabricClient> => signInDeployment();

const API = 'https://api.fabric.microsoft.com/v1';

/**
 * Tables the Lakehouse SQL endpoint sees after a metadata sync (names like `mdm_pub.<model>_<entity>`).
 * The Lakehouse table API refuses schema-enabled lakehouses, and OneLake DFS needs a storage scope the
 * Rayfin sign-in lacks, so this asks the SQL endpoint (Item.ReadWrite.All).
 */
export async function lakehouseTables(lakehouse = 'mdm_publication'): Promise<string[]> {
  const ws = fabricWorkspaceId();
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
