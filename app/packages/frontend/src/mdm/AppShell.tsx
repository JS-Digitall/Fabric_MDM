import { useCallback, useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import type { CatalogDto } from '@rayfin-app/shared';
import { useAppTheme } from '@/hooks/use-theme';
import { mdm } from '@/lib/mdm';
import { CatalogDesigner } from './CatalogDesigner';
import { MemberDetail } from './MemberDetail';
import { MemberList } from './MemberList';
import { formatRoute, useRoute, type Route } from './route';
import { Button } from './ui';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; catalog: CatalogDto };

export function AppShell() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const route = useRoute();
  const { isDark, toggleTheme } = useAppTheme();

  const [reloads, setReloads] = useState(0);
  const refresh = useCallback(() => setReloads((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    mdm('getCatalog', {}).then(
      (catalog) => { if (live) setLoad({ state: 'ready', catalog }); },
      (e: unknown) => { if (live) setLoad({ state: 'error', message: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { live = false; };
  }, [reloads]);

  const routeKey = formatRoute(route);
  useEffect(() => { window.scrollTo(0, 0); }, [routeKey]); // each view starts at its top; braces: newer browsers return a Promise

  const catalog = load.state === 'ready' ? load.catalog : null;
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-12 items-center gap-3 border-b border-border bg-card px-4">
        <a href={formatRoute({ view: 'home' })} className="flex items-baseline gap-2">
          <span aria-hidden className="size-2.5 translate-y-[-1px] rounded-[1px] bg-brand" />
          <h1 className="font-heading text-lg">Master Data</h1>
        </a>
        <span className="ml-auto text-sm text-muted-foreground">{catalog?.caller.email}</span>
        <Button variant="ghost" className="size-9 px-0" aria-label={isDark ? 'Use light theme' : 'Use dark theme'} onClick={toggleTheme}>
          {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </Button>
      </header>
      <div className="flex flex-1">
        {catalog && <ModelNav catalog={catalog} route={route} />}
        <main className="min-w-0 flex-1 px-6 py-6 lg:px-10">
          {load.state === 'loading' && <p className="text-muted-foreground" aria-live="polite">Loading catalog…</p>}
          {load.state === 'error' && (
            <div role="alert" className="flex max-w-xl flex-col items-start gap-3 rounded-[var(--radius-lg)] border border-destructive/40 bg-destructive/5 p-4">
              <p className="font-medium">The catalog could not load.</p>
              <p className="text-sm text-muted-foreground">{load.message}</p>
              <Button variant="secondary" onClick={() => { setLoad({ state: 'loading' }); refresh(); }}>Try again</Button>
            </div>
          )}
          {catalog && <Page catalog={catalog} route={route} onChanged={refresh} />}
        </main>
      </div>
    </div>
  );
}

function Page({ catalog, route, onChanged }: { catalog: CatalogDto; route: Route; onChanged: () => void }) {
  switch (route.view) {
    case 'home': return <CatalogDesigner catalog={catalog} onChanged={onChanged} />;
    case 'model': return <CatalogDesigner catalog={catalog} model={route.model} onChanged={onChanged} />;
    case 'entity': return <MemberList key={formatRoute(route)} catalog={catalog} modelCode={route.model} entityCode={route.entity} />;
    case 'member': return <MemberDetail key={formatRoute(route)} catalog={catalog} modelCode={route.model} entityCode={route.entity} code={route.code} />;
    case 'newMember': return <MemberDetail key={formatRoute(route)} catalog={catalog} modelCode={route.model} entityCode={route.entity} />;
  }
}

function ModelNav({ catalog, route }: { catalog: CatalogDto; route: Route }) {
  const active = (r: Route) => formatRoute(r) === formatRoute(route) ? 'page' as const : undefined;
  return (
    <nav aria-label="Models" className="w-56 shrink-0 border-r border-border bg-muted/40 px-3 py-5 text-sm">
      {catalog.models.length === 0 && <p className="px-2 text-muted-foreground">No models</p>}
      <ul className="flex flex-col gap-4">
        {catalog.models.map((m) => {
          const mr: Route = { view: 'model', model: m.code };
          return (
            <li key={m.code}>
              <a href={formatRoute(mr)} aria-current={active(mr)} className="block rounded-sm px-2 py-1 font-heading text-base hover:bg-hover aria-[current=page]:text-brand-foreground">{m.name}</a>
              <ul className="mt-1 flex flex-col border-l border-border pl-2 ml-2">
                {m.entities.map((e) => {
                  const er: Route = { view: 'entity', model: m.code, entity: e.code };
                  return (
                    <li key={e.code}>
                      <a href={formatRoute(er)} aria-current={active(er)} className="block rounded-sm px-2 py-1 hover:bg-hover aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground">{e.name}</a>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
