import { useCallback, useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import type { CatalogDto } from '@rayfin-app/shared';
import { useAppTheme } from '@/hooks/use-theme';
import { mdm } from '@/lib/mdm';
import { CatalogDesigner } from './CatalogDesigner';
import { EntityWorkspace } from './EntityWorkspace';
import { HierarchyView } from './HierarchyView';
import { JobStatusPanel } from './JobStatusPanel';
import { MyAccess } from './MyAccess';
import { RequestDetail } from './requests/RequestDetail';
import { RequestInbox } from './requests/RequestInbox';
import { SecurityScreen } from './security/SecurityScreen';
import { formatRoute, useRoute, type Route } from './route';
import { appName, logo } from '@/brand';
import { Button, ErrorState, LoadingState, Notice } from '@/ui';
import { lockText } from './form';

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

  const [waiting, setWaiting] = useState(0);
  const [decided, setDecided] = useState(0);
  const onDecided = useCallback(() => setDecided((n) => n + 1), []); // a decision changes the count without a route change
  useEffect(() => {
    let live = true;
    mdm('listChangeRequests', { view: 'toDecide', pageSize: 1 }).then(
      (r) => { if (live) setWaiting(r?.total ?? 0); },
      () => { if (live) setWaiting(0); }, // the count is a hint: a failure shows none rather than breaking the shell
    );
    return () => { live = false; };
  }, [routeKey, decided]);

  const catalog = load.state === 'ready' ? load.catalog : null;
  const workspace = route.view === 'entity' || route.view === 'member' || route.view === 'newMember';
  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border bg-card px-4">
        <a href={formatRoute({ view: 'home' })} className="flex items-center gap-2 rounded-[var(--radius)]">
          <img src={logo} alt="" className="size-5" />
          <h1 className="text-300 font-semibold">{appName}</h1>
        </a>
        {catalog && <Breadcrumb catalog={catalog} route={route} />}
        <span className="ml-auto truncate text-200 text-muted-foreground">{catalog?.caller.email}</span>
        {catalog && <MyAccess assignments={catalog.caller.assignments} />}
        <Button variant="ghost" className="size-8 px-0" aria-label={isDark ? 'Use light theme' : 'Use dark theme'} onClick={toggleTheme}>
          {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </Button>
      </header>
      {catalog && <LockBanner catalog={catalog} route={route} />}
      <div className="flex min-h-0 flex-1">
        {catalog && <Rail catalog={catalog} route={route} waiting={waiting} />}
        <main className={workspace && catalog ? 'flex min-w-0 flex-1 flex-col bg-card' : 'min-w-0 flex-1 overflow-auto p-6'}>
          {load.state === 'loading' && <LoadingState label="Loading catalog…" />}
          {load.state === 'error' && (
            <ErrorState title="The catalog could not load." message={load.message} onRetry={() => { setLoad({ state: 'loading' }); refresh(); }} />
          )}
          {catalog && <Page catalog={catalog} route={route} onChanged={refresh} onDecided={onDecided} />}
        </main>
      </div>
    </div>
  );
}

const routeModel = (r: Route) => ('model' in r && r.view !== 'security' ? r.model : undefined);
const routeEntity = (r: Route) => (r.view === 'entity' || r.view === 'member' || r.view === 'newMember' ? r.entity : undefined);

function Breadcrumb({ catalog, route }: { catalog: CatalogDto; route: Route }) {
  const model = catalog.models.find((m) => m.code === routeModel(route));
  if (!model) return null;
  const entity = model.entities.find((e) => e.code === routeEntity(route));
  const here = 'page' as const;
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 text-200 text-muted-foreground">
      <ol className="flex items-center gap-1.5">
        <li><a href={formatRoute({ view: 'model', model: model.code })} aria-current={entity ? undefined : here}
          className="hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground">{model.name}</a></li>
        {entity && (<>
          <li aria-hidden>/</li>
          <li><a href={formatRoute({ view: 'entity', model: model.code, entity: entity.code })} aria-current={here}
            className="font-semibold text-foreground">{entity.name}</a></li>
        </>)}
      </ol>
    </nav>
  );
}

/** On every page of a locked model: who locked it, since when, and their note. */
function LockBanner({ catalog, route }: { catalog: CatalogDto; route: Route }) {
  const lock = catalog.models.find((m) => m.code === routeModel(route))?.lock;
  if (!lock) return null;
  return (
    <Notice tone="info" className="shrink-0 rounded-none border-x-0 border-t-0">
      <span className="font-semibold">{lockText(lock)}</span>{lock.note && <span className="text-muted-foreground"> · {lock.note}</span>}
    </Notice>
  );
}

function Page({ catalog, route, onChanged, onDecided }: { catalog: CatalogDto; route: Route; onChanged: () => void; onDecided: () => void }) {
  switch (route.view) {
    case 'home': return (
      <div className="flex flex-col gap-8">
        {catalog.caller.canCreateModels && <JobStatusPanel />}
        <CatalogDesigner catalog={catalog} onChanged={onChanged} />
      </div>
    );
    case 'model': return <CatalogDesigner catalog={catalog} model={route.model} onChanged={onChanged} />;
    case 'entity':
    case 'member':
    case 'newMember':
      // Keyed by entity only: moving between its members keeps the list mounted.
      return <EntityWorkspace key={`${route.model}/${route.entity}`} catalog={catalog} modelCode={route.model} entityCode={route.entity}
        code={route.view === 'member' ? route.code : undefined} isNew={route.view === 'newMember'}
        request={route.view === 'newMember' ? route.request : undefined} />;
    case 'hierarchy': return <HierarchyView catalog={catalog} modelCode={route.model} hierarchyCode={route.hierarchy} />;
    case 'security': return <SecurityScreen catalog={catalog} model={route.model} entity={route.entity} onChanged={onChanged} />;
    case 'requests': return <RequestInbox key={route.tab} catalog={catalog} tab={route.tab} onDecided={onDecided} />;
    case 'request': return <RequestDetail key={route.id} catalog={catalog} id={route.id} onDecided={onDecided} />;
  }
}

const railLink = 'flex items-center px-2 py-1.5 text-130 text-foreground transition-colors duration-[120ms] hover:bg-hover ' +
  'aria-[current=page]:bg-card aria-[current=page]:font-semibold aria-[current=page]:shadow-[inset_2px_0_0_var(--color-primary)]';
const railLabel = 'px-2 pb-1 pt-2 text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground';

/** Admin reach anywhere: the Security screen has something to show. */
const canAdminAny = (c: CatalogDto) => c.caller.canCreateModels || c.models.some((m) => m.canAdmin || m.entities.some((e) => e.canAdmin));

/** Change requests, models, then the current model's entities, then administration. The current item is marked with the accent edge. */
function Rail({ catalog, route, waiting }: { catalog: CatalogDto; route: Route; waiting: number }) {
  const current = formatRoute(route);
  const model = catalog.models.find((m) => m.code === routeModel(route));
  const entity = routeEntity(route);
  return (
    <div className="w-58 shrink-0 overflow-y-auto border-r border-border bg-background px-2 py-3">
      <nav aria-label="Work">
        <ul className="mb-3">
          <li>
            <a href={formatRoute({ view: 'requests', tab: 'toDecide' })} className={railLink}
              aria-current={route.view === 'requests' || route.view === 'request' ? 'page' : undefined}>
              Change requests
              {waiting > 0 && (<>
                <span aria-hidden className="tabular ml-auto rounded-[var(--radius)] bg-muted px-1.5 text-200 font-semibold">{waiting}</span>
                <span className="sr-only">, {waiting} waiting for you</span>
              </>)}
            </a>
          </li>
        </ul>
      </nav>
      <nav aria-label="Models">
        <p className={railLabel}>Models</p>
        {catalog.models.length === 0 && <p className="px-2 text-130 text-muted-foreground">No models</p>}
        <ul>
          {catalog.models.map((m) => {
            const href = formatRoute({ view: 'model', model: m.code });
            return <li key={m.code}><a href={href} aria-current={href === current ? 'page' : undefined} className={railLink}>{m.name}</a></li>;
          })}
        </ul>
        {model && (<>
          <p className={`${railLabel} mt-3`}>{model.name} entities</p>
          <ul>
            {model.entities.map((e) => (
              <li key={e.code}>
                <a href={formatRoute({ view: 'entity', model: model.code, entity: e.code })} aria-current={e.code === entity ? 'page' : undefined} className={railLink}>{e.name}</a>
              </li>
            ))}
          </ul>
          {model.hierarchies.length > 0 && (<>
            <p className={`${railLabel} mt-3`}>{model.name} hierarchies</p>
            <ul>
              {model.hierarchies.map((h) => {
                const href = formatRoute({ view: 'hierarchy', model: model.code, hierarchy: h.code });
                return <li key={h.code}><a href={href} aria-current={href === current ? 'page' : undefined} className={railLink}>{h.name}</a></li>;
              })}
            </ul>
          </>)}
        </>)}
      </nav>
      {canAdminAny(catalog) && (
        <nav aria-label="Administration">
          <p className={`${railLabel} mt-3`}>Administration</p>
          <ul>
            <li><a href={formatRoute({ view: 'security', model: null, entity: null })} aria-current={route.view === 'security' ? 'page' : undefined} className={railLink}>Security</a></li>
          </ul>
        </nav>
      )}
    </div>
  );
}
