import { expect, test } from 'vitest';
import { findOrCreate, parseArgs } from '../../functions/src/cli/fabric-rest.js';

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
