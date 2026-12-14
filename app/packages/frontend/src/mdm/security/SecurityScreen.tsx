import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CatalogDto } from '@rayfin-app/shared';
import { EmptyState, PageHeader } from '@/ui';
import { formatRoute } from '../route';
import { AccessTab } from './AccessTab';
import { ChangeLogTab } from './ChangeLogTab';
import { FieldAccessTab } from './FieldAccessTab';
import { NotificationsToggle } from './NotificationsToggle';
import { OwnersEditor } from './OwnersEditor';

type Tab = 'access' | 'fields' | 'log';
const TAB_LABEL: Record<Tab, string> = { access: 'Access', fields: 'Field access', log: 'Change log' };

const treeLink = 'flex items-center px-2 py-1.5 text-130 text-foreground transition-colors duration-[120ms] hover:bg-hover ' +
  'aria-[current=page]:bg-card aria-[current=page]:font-semibold aria-[current=page]:shadow-[inset_2px_0_0_var(--color-primary)]';
const treeLabel = 'px-2 pb-1 pt-2 text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground';

/** Access administration organised by model and entity, limited to the caller's admin reach. */
export function SecurityScreen({ catalog, model, entity, onChanged }: {
  catalog: CatalogDto; model: string | null; entity: string | null; onChanged: () => void;
}) {
  const global = catalog.caller.canCreateModels;
  const m = model === null ? null : catalog.models.find((x) => x.code === model) ?? null;
  const e = entity === null ? null : m?.entities.find((x) => x.code === entity && x.canAdmin) ?? null;
  const here = formatRoute({ view: 'security', model, entity });
  const reach = model === null ? global : entity === null ? !!m?.canAdmin : !!e;

  const tree = (
    <nav aria-label="Security scope" className="w-58 shrink-0 self-start border-r border-border pr-2">
      {global && <a href={formatRoute({ view: 'security', model: null, entity: null })} aria-current={here === '#/security' ? 'page' : undefined} className={treeLink}>(all models)</a>}
      {catalog.models.filter((x) => x.canAdmin || x.entities.some((y) => y.canAdmin)).map((x) => {
        const items = [
          ...(x.canAdmin ? [{ label: '(whole model)', href: formatRoute({ view: 'security', model: x.code, entity: null }) }] : []),
          ...x.entities.filter((y) => y.canAdmin).map((y) => ({ label: y.name, href: formatRoute({ view: 'security', model: x.code, entity: y.code }) })),
        ];
        return (
          <section key={x.code} aria-label={x.name}>
            <p className={`${treeLabel} mt-2`}>{x.name}</p>
            <ul>{items.map((i) => <li key={i.href}><a href={i.href} aria-current={i.href === here ? 'page' : undefined} className={treeLink}>{i.label}</a></li>)}</ul>
          </section>
        );
      })}
    </nav>
  );

  return (
    <div className="flex max-w-7xl gap-6">
      {tree}
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {!reach ? (
          <EmptyState title={model === null ? 'Pick a model or entity' : 'Nothing to administer here'}>
            {model === null ? 'Choose where to manage access on the left.' : 'It does not exist, or you are not its administrator.'}
          </EmptyState>
        ) : (<>
          <header className="flex flex-col gap-3">
            <PageHeader title={e?.name ?? m?.name ?? 'All models'} meta={m && (e ? <span className="font-monospace">{`${m.code}.${e.code}`}</span> : '(whole model)')} />
            {m && <OwnersEditor key={here} modelCode={m.code} entityCode={e?.code ?? null} owners={(e ?? m).owners} onSaved={onChanged} />}
            {m && !e && m.canAdmin && <NotificationsToggle key={`n-${m.code}`} modelCode={m.code} />}
          </header>
          <Tabs key={here} tabs={['access', ...(e ? ['fields' as const] : []), ...((m ? m.canAdmin : global) ? ['log' as const] : [])]}>
            {(t) => t === 'access' ? <AccessTab model={m} entity={e} global={global} />
              : t === 'fields' ? <FieldAccessTab modelCode={m!.code} entity={e!} onChanged={onChanged} />
                : <ChangeLogTab modelCode={m?.code ?? null} />}
          </Tabs>
        </>)}
      </div>
    </div>
  );
}

/** ARIA tabs: arrow keys, Home and End move between tabs; only the chosen panel is mounted. */
function Tabs({ tabs, children }: { tabs: Tab[]; children: (t: Tab) => ReactNode }) {
  const [current, setCurrent] = useState<Tab>('access');
  const refs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  function onKey(ev: KeyboardEvent) {
    const i = tabs.indexOf(current);
    const next = { ArrowRight: tabs[(i + 1) % tabs.length], ArrowLeft: tabs[(i - 1 + tabs.length) % tabs.length], Home: tabs[0], End: tabs[tabs.length - 1] }[ev.key];
    if (!next) return;
    ev.preventDefault();
    setCurrent(next);
    refs.current[next]?.focus();
  }
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Security" onKeyDown={onKey} className="flex border-b border-border">
        {tabs.map((t) => (
          <button key={t} ref={(el) => { refs.current[t] = el; }} type="button" role="tab" id={`tab-${t}`} aria-controls={`panel-${t}`}
            aria-selected={t === current} tabIndex={t === current ? 0 : -1} onClick={() => setCurrent(t)}
            className="h-8 px-3 text-130 text-muted-foreground transition-colors duration-[120ms] hover:text-foreground aria-selected:font-semibold aria-selected:text-foreground aria-selected:shadow-[inset_0_-2px_0_var(--color-primary)]">
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${current}`} aria-labelledby={`tab-${current}`}>{children(current)}</div>
    </div>
  );
}
