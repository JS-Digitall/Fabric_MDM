import { expect, test } from 'vitest';
import { backoffMinutes } from '../../functions/src/mdm/jobs.js';

test('backoff waits 1, 5, 15, then 60 minutes', () => {
  expect([1, 2, 3, 4, 5, 10].map(backoffMinutes)).toEqual([1, 5, 15, 60, 60, 60]);
});
