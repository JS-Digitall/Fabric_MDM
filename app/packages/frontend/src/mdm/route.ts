import { useEffect, useState } from 'react';

export type Route =
  | { view: 'home' }
  | { view: 'model'; model: string }
  | { view: 'entity'; model: string; entity: string }
  | { view: 'member'; model: string; entity: string; code: string }
  | { view: 'newMember'; model: string; entity: string };

const enc = encodeURIComponent;

export function formatRoute(r: Route): string {
  switch (r.view) {
    case 'home': return '#/';
    case 'model': return `#/m/${enc(r.model)}`;
    case 'entity': return `#/m/${enc(r.model)}/e/${enc(r.entity)}`;
    case 'member': return `#/m/${enc(r.model)}/e/${enc(r.entity)}/c/${enc(r.code)}`;
    case 'newMember': return `#/m/${enc(r.model)}/e/${enc(r.entity)}/new`;
  }
}

export function parseRoute(hash: string): Route {
  const p = hash.replace(/^#\/?/, '').split('/');
  let d: string[];
  try { d = p.map(decodeURIComponent); } catch { return { view: 'home' }; }
  if (d[0] !== 'm' || !d[1]) return { view: 'home' };
  if (d.length === 2) return { view: 'model', model: d[1] };
  if (d[2] !== 'e' || !d[3]) return { view: 'home' };
  if (d.length === 4) return { view: 'entity', model: d[1], entity: d[3] };
  if (d.length === 5 && d[4] === 'new') return { view: 'newMember', model: d[1], entity: d[3] };
  if (d.length === 6 && d[4] === 'c' && d[5]) return { view: 'member', model: d[1], entity: d[3], code: d[5] };
  return { view: 'home' };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
