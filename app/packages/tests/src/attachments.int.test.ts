import { beforeAll, expect, test } from 'vitest';
import type { Result } from '@rayfin-app/shared';
import { signInAs, type TestClient } from './client.js';
import { grant, uniqueCode } from './db.js';

const m = uniqueCode('at');
let admin: TestClient;
let req: TestClient;
let north: TestClient;
let south: TestClient;
let requestId = '';

const value = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.field}:${e.code}:${e.message}`).join());
  return r.value;
};
const b64 = (s: string) => Buffer.from(s).toString('base64');

beforeAll(async () => {
  await grant('admin@example.com', 'administrator');
  admin = await signInAs('admin@example.com');
  value(await admin.functions.createModel.invoke({ input: { code: m, name: 'Attach' } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Item', name: 'Item', isReference: false } }));
  value(await admin.functions.createEntity.invoke({ input: { modelCode: m, code: 'Region', name: 'Region', isReference: true } }));
  for (const c of ['north', 'south']) value(await admin.functions.createMember.invoke({ input: { modelCode: m, entityCode: 'Region', code: c, values: {} } }));
  value(await admin.functions.addAttribute.invoke({ input: { modelCode: m, entityCode: 'Item', attribute: {
    code: 'region', name: 'region', dataType: 'reference', length: null, mandatory: false, defaultValue: null, displayWidth: null, description: null,
    reference: { modelCode: m, entityCode: 'Region' } } as never } }));
  value(await admin.functions.setScopeAttrs.invoke({ input: { modelCode: m, entityCode: 'Item', scopeAttrs: ['region', null, null] } }));
  value(await admin.functions.setEditMode.invoke({ input: { modelCode: m, entityCode: 'Item', editMode: 'approval' } }));
  await grant('req.at@example.com', 'requestor', { model: m });
  await grant('north.at@example.com', 'approver', { model: m, scope1: 'north' });
  await grant('south.at@example.com', 'approver', { model: m, scope1: 'south' });
  req = await signInAs('req.at@example.com');
  north = await signInAs('north.at@example.com');
  south = await signInAs('south.at@example.com');
  requestId = value(await req.functions.submitChangeRequest.invoke({ input: { modelCode: m, entityCode: 'Item', code: 'A1', kind: 'create', values: { region: 'north' } } })).id;
});

test('the requester attaches a file, an approver who sees the request downloads it', async () => {
  const a = value(await req.functions.addChangeRequestAttachment.invoke({ input: { id: requestId, fileName: 'quote.pdf', contentType: 'application/pdf', content: b64('%PDF-1') } }));
  expect(a).toMatchObject({ fileName: 'quote.pdf', contentType: 'application/pdf', size: 6, uploadedBy: 'req.at@example.com' });
  const d = await north.functions.getChangeRequest.invoke({ input: { id: requestId } });
  expect(d?.attachments.map((x) => x.fileName)).toEqual(['quote.pdf']);
  const f = await north.functions.getChangeRequestAttachment.invoke({ input: { id: requestId, attachmentId: a.id } });
  expect(f && Buffer.from(f.content, 'base64').toString()).toBe('%PDF-1');
});

test('an approver of another scope can neither list nor download it', async () => {
  const d = await north.functions.getChangeRequest.invoke({ input: { id: requestId } });
  const id = d?.attachments[0].id ?? '';
  expect(await south.functions.getChangeRequest.invoke({ input: { id: requestId } })).toBeNull();
  expect(await south.functions.getChangeRequestAttachment.invoke({ input: { id: requestId, attachmentId: id } })).toBeNull();
  await expect(south.functions.addChangeRequestAttachment.invoke({ input: { id: requestId, fileName: 'x.txt', contentType: 'text/plain', content: b64('x') } })).rejects.toThrow(/Forbidden/);
});

test('files over 2 MB, a sixth file, empty or bad content and long names are refused', async () => {
  const add = (fileName: string, content: string) => req.functions.addChangeRequestAttachment.invoke({ input: { id: requestId, fileName, contentType: 'text/plain', content } });
  const big = Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64');
  expect((await add('big.bin', big)).ok).toBe(false);
  expect((await add('empty.txt', '')).ok).toBe(false);
  expect((await add('bad.txt', '***')).ok).toBe(false);
  expect((await add('x'.repeat(256), b64('x'))).ok).toBe(false);
  for (const n of [2, 3, 4, 5]) value(await add(`f${n}.txt`, b64('x')));
  const sixth = await add('f6.txt', b64('x'));
  expect(sixth.ok ? null : sixth.errors[0].message).toBe('At most 5 files per request');
});

test('only the uploader removes a file, and only while the request is open', async () => {
  const list = async () => (await req.functions.getChangeRequest.invoke({ input: { id: requestId } }))?.attachments ?? [];
  const f5 = (await list()).find((x) => x.fileName === 'f5.txt')!;
  const byNorth = await north.functions.deleteChangeRequestAttachment.invoke({ input: { id: requestId, attachmentId: f5.id } });
  expect(byNorth.ok ? null : byNorth.errors[0].message).toBe('Only the person who attached a file removes it');
  value(await req.functions.deleteChangeRequestAttachment.invoke({ input: { id: requestId, attachmentId: f5.id } }));
  expect((await list()).map((x) => x.fileName)).not.toContain('f5.txt');
  value(await req.functions.withdrawChangeRequest.invoke({ input: { id: requestId, expectedRevision: 1 } }));
  const [first] = await list();
  const closed = await req.functions.deleteChangeRequestAttachment.invoke({ input: { id: requestId, attachmentId: first.id } });
  expect(closed.ok ? null : closed.errors[0].message).toBe('This request is closed');
  const add = await req.functions.addChangeRequestAttachment.invoke({ input: { id: requestId, fileName: 'late.txt', contentType: 'text/plain', content: b64('x') } });
  expect(add.ok ? null : add.errors[0].message).toBe('This request is closed');
});
