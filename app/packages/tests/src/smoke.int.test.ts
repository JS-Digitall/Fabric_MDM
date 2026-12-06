import { expect, test } from 'vitest';
import { signInAs, userId } from './client.js';

test('signed-in user can create and read the starter entity', async () => {
  const c = await signInAs('smoke@example.com');
  const created = await c.data.Item.create({
    title: 'smoke',
    done: false,
    createdAt: new Date(),
    owner_id: await userId(c),
  });
  const rows = await c.data.Item.select(['id']).execute();
  expect(rows.map((r) => r.id)).toContain(created.id);
});
