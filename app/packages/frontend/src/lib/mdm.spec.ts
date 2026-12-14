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

  test('an internal error with an invocationId adds the reference', () => {
    expect(functionErrorMessage(failed({ errorCode: 'InternalError', invocationId: 'abc-123' })))
      .toBe('Something went wrong on the server. Try again; if it keeps happening, tell your administrator. Reference: abc-123');
  });

  test('an internal error without an invocationId stays as today', () => {
    expect(functionErrorMessage(failed({ errorCode: 'InternalError' })))
      .toBe('Something went wrong on the server. Try again; if it keeps happening, tell your administrator.');
  });

  test('an empty invocationId adds no reference', () => {
    expect(functionErrorMessage(failed({ errorCode: 'InternalError', invocationId: '' })))
      .toBe('Something went wrong on the server. Try again; if it keeps happening, tell your administrator.');
  });

  test('refusals never show a reference', () => {
    const msg = functionErrorMessage(failed({ errorCode: 'UserThrown', message: 'Forbidden: write on M.E', invocationId: 'abc-123' }));
    expect(msg).toBe("You don't have permission: write on M.E");
  });

  test('anything else keeps its message', () => {
    expect(functionErrorMessage(new Error('boom'))).toBe('boom');
    expect(functionErrorMessage(new Error('Function invocation failed: plain text'))).toBe('plain text');
    expect(functionErrorMessage('x')).toBe('x');
  });
});
