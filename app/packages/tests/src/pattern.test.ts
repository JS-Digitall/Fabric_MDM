import { describe, expect, test } from 'vitest';
import { patternMatcher } from '../../functions/src/mdm/pattern.js';

const slow = '^(a+)+$', text = 'a'.repeat(40) + '!';

describe('patternMatcher', () => {
  test('matches, ignoring case', () => {
    const m = patternMatcher();
    expect([m('^[A-Z]{2}\\d+$', 'de12'), m('^x$', 'y')]).toEqual([true, false]);
  });
  test('a slow pattern ends as null and is not tried again', () => {
    const m = patternMatcher(200), t = performance.now();
    expect([m(slow, text), m(slow, text), m(slow, 'aaa')]).toEqual([null, null, null]);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(m('^b$', 'b')).toBe(true); // other patterns still run
  });
  test('after three timeouts nothing runs any more', () => {
    const m = patternMatcher(100);
    for (const p of ['^(a+)+$', '^(a+)+b$', '^(a+)+c$']) expect(m(p, text)).toBeNull();
    expect(m('^b$', 'b')).toBeNull();
  });
});
