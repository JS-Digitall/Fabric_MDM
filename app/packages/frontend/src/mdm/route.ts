import { useEffect, useState } from 'react';

export type Route =
  | { view: 'home' }
  | { view: 'model'; model: string }
  | { view: 'entity'; model: string; entity: string }
  | { view: 'hierarchy'; model: string; hierarchy: string }
  | { view: 'member'; model: string; entity: string; code: string }
  | { view: 'newMember'; model: string; entity: string; request?: string }
  | { view: 'security'; model: string | null; entity: string | null }
  | { view: 'requests'; tab: 'toDecide' | 'mine' }
  | { view: 'request'; id: string };

const enc = encodeURIComponent;

export function formatRoute(r: Route): string {
  switch (r.view) {
    case 'home': return '#/';
    case 'model': return `#/m/${enc(r.model)}`;
    case 'entity': return `#/m/${enc(r.model)}/e/${enc(r.entity)}`;
    case 'hierarchy': return `#/m/${enc(r.model)}/h/${enc(r.hierarchy)}`;
    case 'member': return `#/m/${enc(r.model)}/e/${enc(r.entity)}/c/${enc(r.code)}`;
    case 'newMember': return `#/m/${enc(r.model)}/e/${enc(r.entity)}/new${r.request === undefined ? '' : `/r/${enc(r.request)}`}`;
    case 'security': return `#/security${r.model === null ? '' : `/m/${enc(r.model)}${r.entity === null ? '' : `/e/${enc(r.entity)}`}`}`;
    case 'requests': return r.tab === 'mine' ? '#/requests/mine' : '#/requests';
    case 'request': return `#/requests/r/${enc(r.id)}`;
  }
}

export function parseRoute(hash: string): Route {
  const p = hash.replace(/^#\/?/, '').split('/');
  let d: string[];
  try { d = p.map(decodeURIComponent); } catch { return { view: 'home' }; }
  if (d[0] === 'security') {
    if (d.length === 1) return { view: 'security', model: null, entity: null };
    if (d[1] !== 'm' || !d[2]) return { view: 'home' };
    if (d.length === 3) return { view: 'security', model: d[2], entity: null };
    if (d.length === 5 && d[3] === 'e' && d[4]) return { view: 'security', model: d[2], entity: d[4] };
    return { view: 'home' };
  }
  if (d[0] === 'requests') {
    if (d.length === 1) return { view: 'requests', tab: 'toDecide' };
    if (d.length === 2 && d[1] === 'mine') return { view: 'requests', tab: 'mine' };
    if (d.length === 3 && d[1] === 'r' && d[2]) return { view: 'request', id: d[2] };
    return { view: 'home' };
  }
  if (d[0] !== 'm' || !d[1]) return { view: 'home' };
  if (d.length === 2) return { view: 'model', model: d[1] };
  if (d.length === 4 && d[2] === 'h' && d[3]) return { view: 'hierarchy', model: d[1], hierarchy: d[3] };
  if (d[2] !== 'e' || !d[3]) return { view: 'home' };
  if (d.length === 4) return { view: 'entity', model: d[1], entity: d[3] };
  if (d.length === 5 && d[4] === 'new') return { view: 'newMember', model: d[1], entity: d[3] };
  if (d.length === 7 && d[4] === 'new' && d[5] === 'r' && d[6]) return { view: 'newMember', model: d[1], entity: d[3], request: d[6] };
  if (d.length === 6 && d[4] === 'c' && d[5]) return { view: 'member', model: d[1], entity: d[3], code: d[5] };
  return { view: 'home' };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    let shown = formatRoute(parseRoute(window.location.hash));
    const on = () => {
      const next = parseRoute(window.location.hash);
      if (guard && formatRoute(next) !== shown) {
        const attempted = window.location.hash;
        window.history.replaceState(null, '', shown); // put the address back without a new history entry
        guard(attempted);
        return;
      }
      shown = formatRoute(next);
      setRoute(next);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

let guard: ((attemptedHash: string) => void) | null = null;
const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); };

/**
 * While set (unsaved edits), hash navigation is refused: the address is restored and the guard
 * is told where the user tried to go. Closing or reloading the tab asks the browser to confirm.
 */
export function setNavigationGuard(next: ((attemptedHash: string) => void) | null): void {
  if (next && !guard) window.addEventListener('beforeunload', onBeforeUnload);
  if (!next && guard) window.removeEventListener('beforeunload', onBeforeUnload);
  guard = next;
}
