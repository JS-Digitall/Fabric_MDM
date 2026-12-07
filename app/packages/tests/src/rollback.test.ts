import { describe, expect, test } from 'vitest';
import { canonical } from '../../functions/src/mdm/change-requests.js';

describe('rollback value comparison', () => {
  test('decimals compare without trailing zeros', () => {
    expect(canonical('decimal', '12.5000')).toEqual(canonical('decimal', 12.5));
    expect(canonical('decimal', '10.0000')).toEqual(canonical('decimal', '10'));
    expect(canonical('decimal', '10.5')).not.toEqual(canonical('decimal', '10.05'));
  });
  test('a date with a time part equals the bare date', () => {
    expect(canonical('date', '2020-01-02T00:00:00.000Z')).toEqual(canonical('date', '2020-01-02'));
  });
  test('null equals undefined', () => {
    expect(canonical('text', null)).toEqual(canonical('text', undefined));
    expect(canonical('text', 'a')).not.toEqual(canonical('text', null));
  });
});
