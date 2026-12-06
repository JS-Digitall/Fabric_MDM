import { describe, expect, it } from 'vitest';
import { formatRoute, parseRoute, type Route } from './route';

describe('route', () => {
  const routes: Route[] = [
    { view: 'home' },
    { view: 'model', model: 'crm' },
    { view: 'entity', model: 'crm', entity: 'Customer' },
    { view: 'member', model: 'crm', entity: 'Customer', code: 'C-1.a' },
    { view: 'newMember', model: 'crm', entity: 'Customer' },
  ];
  it.each(routes)('round-trips %o', (r) => {
    expect(parseRoute(formatRoute(r))).toEqual(r);
  });
  it('uses the documented hash format', () => {
    expect(formatRoute({ view: 'member', model: 'crm', entity: 'Customer', code: 'C1' })).toBe('#/m/crm/e/Customer/c/C1');
    expect(formatRoute({ view: 'newMember', model: 'crm', entity: 'Customer' })).toBe('#/m/crm/e/Customer/new');
  });
  it('unknown hashes go home', () => {
    for (const h of ['', '#', '#/x/y', '#/m/', '#/m/crm/e/Customer/c/']) expect(parseRoute(h)).toEqual({ view: 'home' });
  });
});
