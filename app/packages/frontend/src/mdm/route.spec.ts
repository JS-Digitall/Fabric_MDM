import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatRoute, parseRoute, setNavigationGuard, useRoute, type Route } from './route';

describe('route', () => {
  const routes: Route[] = [
    { view: 'home' },
    { view: 'model', model: 'crm' },
    { view: 'entity', model: 'crm', entity: 'Customer' },
    { view: 'member', model: 'crm', entity: 'Customer', code: 'C-1.a' },
    { view: 'newMember', model: 'crm', entity: 'Customer' },
    { view: 'security', model: null, entity: null },
    { view: 'security', model: 'crm', entity: null },
    { view: 'security', model: 'crm', entity: 'Customer' },
  ];
  it.each(routes)('round-trips %o', (r) => {
    expect(parseRoute(formatRoute(r))).toEqual(r);
  });
  it('uses the documented hash format', () => {
    expect(formatRoute({ view: 'member', model: 'crm', entity: 'Customer', code: 'C1' })).toBe('#/m/crm/e/Customer/c/C1');
    expect(formatRoute({ view: 'newMember', model: 'crm', entity: 'Customer' })).toBe('#/m/crm/e/Customer/new');
    expect(formatRoute({ view: 'security', model: null, entity: null })).toBe('#/security');
    expect(formatRoute({ view: 'security', model: 'crm', entity: null })).toBe('#/security/m/crm');
    expect(formatRoute({ view: 'security', model: 'crm', entity: 'Customer' })).toBe('#/security/m/crm/e/Customer');
  });
  it('unknown hashes go home', () => {
    for (const h of ['', '#', '#/x/y', '#/m/', '#/m/crm/e/Customer/c/', '#/security/x', '#/security/m/crm/e/']) expect(parseRoute(h)).toEqual({ view: 'home' });
  });
});

describe('navigation guard', () => {
  afterEach(() => setNavigationGuard(null));
  const go = (hash: string) => act(() => {
    window.history.pushState(null, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });

  it('keeps the route, restores the hash and hands over the attempted hash', () => {
    window.history.replaceState(null, '', '#/m/crm');
    const { result } = renderHook(() => useRoute());
    const guard = vi.fn();
    setNavigationGuard(guard);
    go('#/m/other');
    expect(result.current).toEqual({ view: 'model', model: 'crm' });
    expect(window.location.hash).toBe('#/m/crm');
    expect(guard).toHaveBeenCalledWith('#/m/other');
  });

  it('lets navigation through without a guard', () => {
    window.history.replaceState(null, '', '#/m/crm');
    const { result } = renderHook(() => useRoute());
    go('#/m/other');
    expect(result.current).toEqual({ view: 'model', model: 'other' });
  });

  it('asks the browser to confirm leaving the page while guarded', () => {
    setNavigationGuard(vi.fn());
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});
