import { describe, expect, test } from 'vitest';
import { functionErrorMessage } from './mdm';

const failed = (body: unknown) => new Error(`Function invocation failed: ${JSON.stringify(body)}`);

describe('functionErrorMessage', () => {
  test('a refused call reads as a permission message', () => {
    expect(functionErrorMessage(failed({ errorCode: 'UserThrown', message: 'Forbidden: write on M.E' })))
      .toBe("You don't have permission: write on M.E");
  });

  test('other user errors keep their message', () => {
    expect(functionErrorMessage(failed({ errorCode: 'UserThrown', message: 'Invalid cursor' }))).toBe('Invalid cursor');
  });

  test('an internal error does not leak its details', () => {
    const msg = functionErrorMessage(failed({ errorCode: 'InternalError', message: 'An internal execution error occured', properties: { error_message: 'secret' } }));
    expect(msg).toMatch(/went wrong on the server/);
    expect(msg).not.toMatch(/secret/);
  });

  test('anything else keeps its message', () => {
    expect(functionErrorMessage(new Error('boom'))).toBe('boom');
    expect(functionErrorMessage(new Error('Function invocation failed: plain text'))).toBe('plain text');
    expect(functionErrorMessage('x')).toBe('x');
  });
});
