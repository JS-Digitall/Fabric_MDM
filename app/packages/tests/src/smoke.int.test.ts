import { expect, test } from 'vitest';
import { signInAs, userId } from './client.js';

test('nobody can write to the starter entity', async () => {
  const c = await signInAs('smoke@example.com');
  await expect(c.data.Item.create({ title: 'smoke', done: false, createdAt: new Date(), owner_id: await userId(c) })).rejects.toThrow();
  expect(await c.data.Item.select(['id']).execute()).toEqual([]);
});
