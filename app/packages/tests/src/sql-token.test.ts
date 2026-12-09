import { expect, test } from 'vitest';
import { needsRefresh, tokenExpiresAt } from '../../functions/src/sql-token.js';

const jwt = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;

test('tokenExpiresAt reads exp as epoch milliseconds', () => {
  expect(tokenExpiresAt(jwt({ exp: 2_000_000_000 }))).toBe(2_000_000_000_000);
});

test('tokenExpiresAt is null for unreadable tokens', () => {
  expect(tokenExpiresAt('garbage')).toBeNull();
  expect(tokenExpiresAt(jwt({ sub: 'x' }))).toBeNull();
  expect(tokenExpiresAt('h.!!!.s')).toBeNull();
});

test('needsRefresh within the 5 minute margin or when expiry is unknown', () => {
  expect(needsRefresh(null, 0)).toBe(true);
  expect(needsRefresh(1_000_000, 1_000_000 - 300_001)).toBe(false);
  expect(needsRefresh(1_000_000, 1_000_000 - 299_999)).toBe(true);
});
