import { expect, test } from 'vitest';
import { ensureShortcut, findOrCreate, parseArgs } from '../../functions/src/cli/fabric-rest.js';

const WS = 'ca0903ad-f7e3-4c44-8efa-634aab116e5d';

test('parseArgs needs a workspace GUID', () => {
  expect(parseArgs(['--workspace-id', WS])).toEqual({ workspaceId: WS, shortcut: false });
  expect(parseArgs(['--workspace-id', WS, '--shortcut'])).toEqual({ workspaceId: WS, shortcut: true });
  expect(() => parseArgs([])).toThrow(/workspace-id/);
  expect(() => parseArgs(['--workspace-id', 'abc'])).toThrow(/workspace-id/);
});

type Call = { url: string; method: string; body?: unknown };
function stub(responses: Array<{ status: number; json?: unknown; location?: string }>) {
  const calls: Call[] = [];
  const f = async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const r = responses.shift();
    if (!r) throw new Error(`unexpected call ${String(url)}`);
    return new Response(r.json === undefined ? null : JSON.stringify(r.json), { status: r.status, headers: { 'Retry-After': '0', ...(r.location ? { Location: r.location } : {}) } });
  };
  return { calls, fetch: f as typeof fetch };
}

test('findOrCreate returns an existing item without creating', async () => {
  const s = stub([{ status: 200, json: { value: [{ id: 'x1', displayName: 'mdm' }] } }]);
  expect(await findOrCreate('tok', WS, 'sqlDatabases', 'mdm', undefined, s.fetch)).toEqual({ id: 'x1', created: false });
  expect(s.calls.map((c) => c.method)).toEqual(['GET']);
});

test('findOrCreate creates and follows a long-running operation', async () => {
  const s = stub([
    { status: 200, json: { value: [] } },
    { status: 202, location: 'https://api.fabric.microsoft.com/v1/operations/op1' },
    { status: 200, json: { status: 'Running' } },
    { status: 200, json: { status: 'Succeeded' } },
    { status: 200, json: { value: [{ id: 'l1', displayName: 'mdm_publication' }] } },
  ]);
  const r = await findOrCreate('tok', WS, 'lakehouses', 'mdm_publication', { creationPayload: { enableSchemas: true } }, s.fetch);
  expect(r).toEqual({ id: 'l1', created: true });
  expect(s.calls[1]).toEqual({ url: `https://api.fabric.microsoft.com/v1/workspaces/${WS}/lakehouses`, method: 'POST', body: { displayName: 'mdm_publication', creationPayload: { enableSchemas: true } } });
});

test('findOrCreate surfaces a failed operation', async () => {
  const s = stub([
    { status: 200, json: { value: [] } },
    { status: 202, location: 'https://api.fabric.microsoft.com/v1/operations/op2' },
    { status: 200, json: { status: 'Failed', error: { message: 'no capacity' } } },
  ]);
  await expect(findOrCreate('tok', WS, 'sqlDatabases', 'mdm', undefined, s.fetch)).rejects.toThrow(/no capacity/);
});


const LH = 'fcf1c21a-29d5-4a46-b4dc-7893d497c9f9';
const DB = '2803b46b-8084-43db-8f94-547728ffe2b1';
const ITEMS = `https://api.fabric.microsoft.com/v1/workspaces/${WS}/items/${LH}`;
const shortcut = { name: 'mdm_pub', path: 'Tables', target: { oneLake: { workspaceId: WS, itemId: DB, path: 'Tables/pub' } } };
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64');
const unb64 = (s: string) => JSON.parse(Buffer.from(s, 'base64').toString()) as unknown;
const other = { name: 'keep_me', path: '/Files', target: { type: 'OneLake', oneLake: { workspaceId: WS, itemId: 'x', path: 'Files/y' } } };
const definition = (shortcuts: unknown[]) => ({ definition: { parts: [
  { path: 'lakehouse.metadata.json', payload: b64({ defaultSchema: 'dbo' }), payloadType: 'InlineBase64' },
  { path: 'shortcuts.metadata.json', payload: b64(shortcuts), payloadType: 'InlineBase64' },
  { path: '.platform', payload: b64({ metadata: { type: 'Lakehouse' } }), payloadType: 'InlineBase64' },
] } });

test('ensureShortcut leaves an existing shortcut alone', async () => {
  const s = stub([{ status: 200, json: definition([{ ...shortcut, path: '/Tables', target: { type: 'OneLake', ...shortcut.target } }]) }]);
  expect(await ensureShortcut('tok', WS, LH, shortcut, s.fetch)).toEqual({ created: false });
  expect(s.calls).toEqual([{ url: `${ITEMS}/getDefinition`, method: 'POST', body: undefined }]);
});

test('ensureShortcut adds a missing shortcut and keeps the others', async () => {
  const s = stub([
    { status: 202, location: 'https://api.fabric.microsoft.com/v1/operations/op3' },
    { status: 200, json: { status: 'Succeeded' } },
    { status: 200, json: definition([other]) },
    { status: 200 },
  ]);
  expect(await ensureShortcut('tok', WS, LH, shortcut, s.fetch)).toEqual({ created: true });
  expect(s.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    `POST ${ITEMS}/getDefinition`, 'GET https://api.fabric.microsoft.com/v1/operations/op3',
    'GET https://api.fabric.microsoft.com/v1/operations/op3/result', `POST ${ITEMS}/updateDefinition`,
  ]);
  const parts = (s.calls[3].body as { definition: { parts: Array<{ path: string; payload: string }> } }).definition.parts;
  expect(parts.map((p) => p.path)).toEqual(['lakehouse.metadata.json', 'shortcuts.metadata.json']);
  expect(unb64(parts[1].payload)).toEqual([other, { name: 'mdm_pub', path: '/Tables', target: { type: 'OneLake', oneLake: shortcut.target.oneLake } }]);
});

test('ensureShortcut surfaces other errors', async () => {
  const s = stub([{ status: 403, json: { errorCode: 'Forbidden' } }]);
  await expect(ensureShortcut('tok', WS, LH, shortcut, s.fetch)).rejects.toThrow(/403/);
});