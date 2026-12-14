import { expect, test } from 'vitest';
import { backoffMinutes, isDue } from '../../functions/src/mdm/jobs.js';

test('backoff waits 1, 5, 15, then 60 minutes', () => {
  expect([1, 2, 3, 4, 5, 10].map(backoffMinutes)).toEqual([1, 5, 15, 60, 60, 60]);
});

test('a job is due when never started or its interval has passed', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  const ago = (min: number) => new Date(now.getTime() - min * 60_000);
  expect(isDue({ everyMinutes: 1440, lastStartedAt: null }, now)).toBe(true);
  expect(isDue({ everyMinutes: 1440, lastStartedAt: ago(1439) }, now)).toBe(false);
  expect(isDue({ everyMinutes: 1440, lastStartedAt: ago(1440) }, now)).toBe(true);
  expect(isDue({ everyMinutes: 0, lastStartedAt: now }, now)).toBe(true);
});

test('a job that stopped at the time budget is due again at once', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  expect(isDue({ everyMinutes: 1440, lastStartedAt: now, lastOutcome: 'partial' }, now)).toBe(true);
  expect(isDue({ everyMinutes: 1440, lastStartedAt: now, lastOutcome: 'ok' }, now)).toBe(false);
});
