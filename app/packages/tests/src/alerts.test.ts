import { describe, expect, test } from 'vitest';
import { alertMessages } from '../../functions/src/mdm/alerts.js';
import { failuresFromTelemetry } from '../../ops/src/alerts.js';

describe('failuresFromTelemetry', () => {
  test('keeps the call id, Function and time, and drops rows without a call', () => {
    const json = JSON.stringify({ status: 'success', count: 2, rows: [
      { timestamp: '2026-12-14T17:37:26.1246377Z', operation_Name: 'publishEntity', operation_Id: 'abc' },
      { timestamp: '2026-12-14T17:38:00Z', operation_Name: '', operation_Id: '' },
    ] });
    expect(failuresFromTelemetry(json)).toEqual([{ ref: 'abc', functionName: 'publishEntity', at: '2026-12-14T17:37:26.1246377Z' }]);
  });
  test('a failed query is an error', () => {
    expect(() => failuresFromTelemetry(JSON.stringify({ status: 'failed', error: { code: 'X', message: 'bad query' } }))).toThrow('bad query');
  });
});

describe('alertMessages', () => {
  const at = new Date('2026-12-14T10:00:00Z');
  test('one message per administrator naming the count and the Functions, no model', () => {
    const ms = alertMessages([{ ref: 'a', functionName: 'publishEntity' }, { ref: 'b', functionName: 'importMembers' }, { ref: 'c', functionName: 'publishEntity' }],
      ['ops1@example.com', 'ops2@example.com'], 'https://app.example.com/', at);
    expect(ms.map((m) => [m.to, m.subject])).toEqual([
      ['ops1@example.com', '3 failed calls in Fabric MDM: importMembers, publishEntity'],
      ['ops2@example.com', '3 failed calls in Fabric MDM: importMembers, publishEntity'],
    ]);
    expect(ms[0]).toMatchObject({ audience: 'person', kind: 'alert.raised', modelCode: null, requestId: null, link: 'https://app.example.com/', occurredAt: at.toISOString() });
    expect(ms[0].id).toBe('alert:a:ops1@example.com');
  });
  test('a single failure reads naturally', () => {
    expect(alertMessages([{ ref: 'a', functionName: 'publishEntity' }], ['o@example.com'], 'https://x', at)[0].subject)
      .toBe('1 failed call in Fabric MDM: publishEntity');
  });
});
