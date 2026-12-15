import { createContext, useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronRight } from 'lucide-react';
import type { CatalogDto, HierarchyDto, HierarchyNode, HierarchyParent } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Notice, PageHeader } from '@/ui';
import { chain } from './hierarchy-chain';
import { ExportButton } from './import/ExportButton';
import { hierarchySource } from './import/export';
import { formatRoute } from './route';

const PAGE = 100;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Shared by every level of one tree: which item takes Tab (roving tabindex) and the Function's address. */
const TreeCtx = createContext<{ where: { modelCode: string; hierarchyCode: string }; active: string | null; setActive: (k: string) => void }>(null!);

/** A derived hierarchy as a tree: each node loads its children when expanded, a page at a time. */
export function HierarchyView({ catalog, modelCode, hierarchyCode }: { catalog: CatalogDto; modelCode: string; hierarchyCode: string }) {
  const h = catalog.models.find((m) => m.code === modelCode)?.hierarchies.find((x) => x.code === hierarchyCode);
  if (!h) {
    return (
      <p className="text-muted-foreground">No hierarchy “{hierarchyCode}”, or you have no access to it.{' '}
        <a className="text-brand-foreground underline" href={formatRoute({ view: 'model', model: modelCode })}>Back to the model</a>
      </p>
    );
  }
  return <Tree key={`${modelCode}/${hierarchyCode}`} catalog={catalog} modelCode={modelCode} hierarchy={h} />;
}

function Tree({ catalog, modelCode, hierarchy: h }: { catalog: CatalogDto; modelCode: string; hierarchy: HierarchyDto }) {
  const [active, setActive] = useState<string | null>(null);
  const where = { modelCode, hierarchyCode: h.code };

  // Up, Down, Home and End move between the visible items; collapsed children are not rendered, so DOM order is the visible order.
  function onKeyDown(e: KeyboardEvent<HTMLUListElement>) {
    const list = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const i = list.indexOf(e.target as HTMLElement);
    if (i < 0) return;
    const to = { ArrowDown: list[i + 1], ArrowUp: list[i - 1], Home: list[0], End: list[list.length - 1] }[e.key];
    if (e.key in { ArrowDown: 1, ArrowUp: 1, Home: 1, End: 1 }) e.preventDefault();
    to?.focus();
  }

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <header className="flex flex-col gap-1">
        <PageHeader title={h.name} meta={chain(catalog, h).preview} actions={<ExportButton source={hierarchySource(modelCode, h.code)} />} />
        {h.description && <p className="text-130 text-muted-foreground">{h.description}</p>}
      </header>
      <TreeCtx.Provider value={{ where, active, setActive }}>
        <ul role="tree" aria-label={h.name} onKeyDown={onKeyDown} className="flex flex-col rounded-[var(--radius)] border border-border bg-card py-1"
          onFocus={(e) => { const k = (e.target as HTMLElement).dataset.key; if (k) setActive(k); }}>
          <Branch parent={null} depth={1} />
        </ul>
      </TreeCtx.Provider>
    </div>
  );
}

const keyOf = (p: Exclude<HierarchyParent, null>) => (p === 'none' ? 'none' : `${p.level}:${p.code}`);
const indent = (depth: number) => ({ paddingLeft: `${(depth - 1) * 20 + 4}px` });
const itemClass = 'outline-none [&:focus-visible>div]:outline-2 [&:focus-visible>div]:outline-offset-[-2px] [&:focus-visible>div]:outline-[var(--color-ring)] [&:focus-visible>div]:outline-solid';
const rowClass = 'flex h-8 items-center gap-1.5 pr-2 hover:bg-hover';

/** One parent's children, paged with a "Show more" item; at the top, (none) follows when it has members. */
function Branch({ parent, depth }: { parent: HierarchyParent; depth: number }) {
  const { where, active } = useContext(TreeCtx);
  const [nodes, setNodes] = useState<HierarchyNode[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [hasNone, setHasNone] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const focusAfter = useRef<string | null>(null);
  const moreRef = useRef<HTMLLIElement>(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const fetchPage = (after?: string) => {
    mdm('getHierarchyChildren', { ...where, parent, pageSize: PAGE, ...(after ? { after } : {}) }).then((r) => {
      if (!live.current) return;
      setNodes((n) => (after ? [...n, ...r.nodes] : r.nodes));
      setNext(r.nextCursor);
      setHasNone(r.hasNone);
      if (after && r.nodes[0]) focusAfter.current = `${r.nodes[0].level}:${r.nodes[0].code}`;
    }, (e: unknown) => { if (live.current) setError(errorText(e)); }).finally(() => { if (live.current) setLoading(false); });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loads once per mounted branch; a collapsed node unmounts its branch
  useEffect(() => fetchPage(), []);

  // After Show more, focus goes to the first new node, since the Show more item it was on is gone.
  useEffect(() => {
    const k = focusAfter.current;
    if (!k) return;
    focusAfter.current = null;
    const tree = moreRef.current?.closest('[role="tree"]') ?? document.querySelector('[role="tree"]');
    Array.from(tree?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []).find((el) => el.dataset.key === k)?.focus();
  }, [nodes]);

  const moreKey = `more:${parent === null ? 'top' : keyOf(parent)}`;
  const more = () => {
    if (loading || !next) return;
    setLoading(true);
    setError(null);
    fetchPage(next);
  };
  return (
    <>
      {nodes.map((n, i) => <NodeItem key={`${n.level}:${n.code}`} node={n} depth={depth} first={parent === null && i === 0 && active === null} />)}
      {next && (
        <li ref={moreRef} role="treeitem" data-key={moreKey} tabIndex={active === moreKey ? 0 : -1} className={itemClass}
          onClick={more} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); more(); } }}>
          <div className={`${rowClass} cursor-pointer text-brand-foreground`} style={indent(depth + 1)}>{loading ? 'Loading…' : 'Show more'}</div>
        </li>
      )}
      {parent === null && hasNone && <NodeItem node={null} depth={depth} first={nodes.length === 0 && active === null} />}
      {error && <li role="none" style={indent(depth + 1)}><Notice tone="danger">Could not load: {error}</Notice></li>}
      {loading && nodes.length === 0 && <li role="none" className="h-8 text-130 text-muted-foreground" style={indent(depth + 1)}>Loading…</li>}
      {!loading && !error && parent === null && nodes.length === 0 && !hasNone && <li role="none" className="px-2 py-1 text-130 text-muted-foreground">No members</li>}
    </>
  );
}

/** A member node, or (none) when `node` is null. Enter or a click on the label opens the member; Right and Left expand and collapse. */
function NodeItem({ node, depth, first }: { node: HierarchyNode | null; depth: number; first: boolean }) {
  const { active, setActive } = useContext(TreeCtx);
  const [open, setOpen] = useState(false);
  const labelId = useId();
  const ref = useRef<HTMLLIElement>(null);
  const key = node ? `${node.level}:${node.code}` : 'none';
  const expandable = node ? node.hasChildren : true;
  const openMember = () => {
    if (node) window.location.hash = formatRoute({ view: 'member', model: node.modelCode, entity: node.entityCode, code: node.code });
  };
  const toggle = () => { setOpen((o) => !o); setActive(key); ref.current?.focus(); };

  function onKeyDown(e: KeyboardEvent<HTMLLIElement>) {
    if (e.target !== e.currentTarget) return; // a key on a child item bubbles through its ancestors
    if (e.key === 'ArrowRight' && expandable) {
      e.preventDefault();
      if (!open) setOpen(true);
      else e.currentTarget.querySelector<HTMLElement>(':scope > ul > [role="treeitem"]')?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (open) setOpen(false);
      else e.currentTarget.parentElement?.closest<HTMLElement>('[role="treeitem"]')?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (node) openMember(); else setOpen((o) => !o);
    }
  }

  return (
    <li ref={ref} role="treeitem" data-key={key} aria-labelledby={labelId} aria-expanded={expandable ? open : undefined}
      tabIndex={active === key || first ? 0 : -1} onKeyDown={onKeyDown} className={itemClass}>
      <div className={rowClass} style={indent(depth)}>
        {expandable
          ? <span data-testid="toggle" aria-hidden onClick={toggle} className="flex size-5 cursor-pointer items-center justify-center text-muted-foreground">
            <ChevronRight className={`size-4 ${open ? 'rotate-90' : ''}`} />
          </span>
          : <span aria-hidden className="size-5" />}
        <span id={labelId} onClick={node ? openMember : toggle}
          className={node ? 'cursor-pointer truncate underline-offset-2 hover:underline' : 'cursor-pointer text-muted-foreground'}>
          {node ? node.name ?? node.code : '(none)'}
        </span>
        {node?.name && <span className="truncate text-200 text-muted-foreground">{node.code}</span>}
      </div>
      {open && <ul role="group"><Branch parent={node ? { level: node.level, code: node.code } : 'none'} depth={depth + 1} /></ul>}
    </li>
  );
}
