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
  test('checks that stay just under the limit use it up too', () => {
    // grow the text until one check takes 150 ms or more on this machine (each character doubles the time)
    const probe = patternMatcher(10_000);
    const time = (v: string) => { const t = performance.now(); probe(slow, v); return performance.now() - t; };
    let near = 'a'.repeat(16) + '!';
    while (Math.min(time(near), time(near)) < 150) near = 'a' + near;
    const m = patternMatcher(2000, 1), t = performance.now();
    const results = [m(slow, near)];
    while (results.at(-1) !== null && results.length < 40) results.push(m(slow, near));
    expect([results[0], results.at(-1), m('^b$', 'b')]).toEqual([false, null, null]);
    expect(performance.now() - t).toBeLessThan(4500);
  }, 30_000);
});
