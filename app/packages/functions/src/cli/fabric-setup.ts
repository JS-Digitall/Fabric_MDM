// Ops CLI: create (idempotently) the Fabric items the deployed app needs.
// Usage: npm run fabric:setup -- --workspace-id <GUID> [--shortcut]
// Prints the values for `rayfin secret set MDM_SQL_SERVER / MDM_SQL_DATABASE`.
import { fabricToken, findOrCreate, getItem, parseArgs } from './fabric-rest.js';

export const SQL_DATABASE = 'mdm';
export const LAKEHOUSE = 'mdm_publication';

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const token = await fabricToken();
  const db = await findOrCreate(token, args.workspaceId, 'sqlDatabases', SQL_DATABASE);
  console.log(`SQL database '${SQL_DATABASE}' ${db.created ? 'created' : 'exists'}: ${db.id}`);
  const lh = await findOrCreate(token, args.workspaceId, 'lakehouses', LAKEHOUSE, { creationPayload: { enableSchemas: true } });
  console.log(`Lakehouse '${LAKEHOUSE}' ${lh.created ? 'created' : 'exists'}: ${lh.id}`);
  const props = (await getItem<{ properties?: { serverFqdn?: string; databaseName?: string } }>(token, args.workspaceId, 'sqlDatabases', db.id)).properties;
  if (!props?.serverFqdn || !props.databaseName) throw new Error('SQL database properties not available yet; rerun in a minute');
  console.log(`MDM_SQL_SERVER=${props.serverFqdn.replace(/,1433$/, '')}`);
  console.log(`MDM_SQL_DATABASE=${props.databaseName}`);
  console.log(`MDM_LAKEHOUSE_ID=${lh.id}`);
  if (args.shortcut) throw new Error('--shortcut is not implemented yet');
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
