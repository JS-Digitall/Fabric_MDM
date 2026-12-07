import { useEffect, useState } from 'react';
import type { CatalogDto, MemberRow } from '@rayfin-app/shared';
import { Button, Dialog, useMediaQuery } from '@/ui';
import { MemberDetail } from './MemberDetail';
import { MemberList } from './MemberList';
import { formatRoute, parseRoute, setNavigationGuard } from './route';

export const SPLIT_QUERY = '(min-width: 1280px)';

/**
 * One entity's members. Wide screens keep the grid beside the open member, so its search, filter,
 * sort and loaded pages survive moving between members; narrow screens show one or the other.
 * While the detail or the grid has unsaved edits, navigation is held; the detail asks to save or
 * discard, the grid asks here.
 */
export function EntityWorkspace({ catalog, modelCode, entityCode, code, isNew }: {
  catalog: CatalogDto; modelCode: string; entityCode: string; code?: string; isNew: boolean;
}) {
  const wide = useMediaQuery(SPLIT_QUERY);
  const [updated, setUpdated] = useState<MemberRow>();
  const [reloadToken, setReloadToken] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [gridCount, setGridCount] = useState(0);
  const [discardToken, setDiscardToken] = useState(0);
  const [detailEpoch, setDetailEpoch] = useState(0); // remounts the detail clean when its edits are discarded but navigation stays held
  const gridDirty = gridCount > 0;
  const routeKey = isNew ? 'new' : code;

  /** On a wide screen the grid stays mounted when only the open member (or none) changes. */
  const keepsList = (h: string) => {
    const r = parseRoute(h);
    return wide && (r.view === 'member' || r.view === 'newMember' || r.view === 'entity') && r.model === modelCode && r.entity === entityCode;
  };

  // Re-runs on every route change, which also re-arms the guard after a pass-through navigation.
  useEffect(() => {
    if (!dirty && !gridDirty) return undefined;
    setNavigationGuard((h) => {
      if (!dirty && keepsList(h)) {
        setNavigationGuard(null);
        window.location.hash = h;
        return;
      }
      setPending(h);
    });
    return () => setNavigationGuard(null);
  }, [dirty, gridDirty, wide, modelCode, entityCode, routeKey]); // eslint-disable-line react-hooks/exhaustive-deps -- keepsList only reads these

  /** Go to the held route: drop the guard first so it goes through. */
  const leave = () => {
    setNavigationGuard(null);
    setDirty(false);
    if (pending) window.location.hash = pending;
    setPending(null);
  };
  /** The detail is done (saved or discarded). Unsaved grid edits that the move would unmount are asked about next. */
  const proceed = () => {
    if (pending && gridDirty && !keepsList(pending)) { setDirty(false); setDetailEpoch((n) => n + 1); return; }
    leave();
  };

  const detail = routeKey !== undefined && (
    <MemberDetail
      key={detailEpoch + formatRoute(isNew ? { view: 'newMember', model: modelCode, entity: entityCode } : { view: 'member', model: modelCode, entity: entityCode, code: code! })}
      catalog={catalog} modelCode={modelCode} entityCode={entityCode} code={isNew ? undefined : code}
      showBack={!wide}
      onDirtyChange={setDirty}
      heldNavigation={pending !== null}
      onDiscard={proceed}
      onSaved={(m) => { setUpdated(m); if (pending) proceed(); }}
      onCreated={() => { setNavigationGuard(null); setDirty(false); setPending(null); setReloadToken((n) => n + 1); }}
    />
  );

  if (detail && !wide) return <div className="min-h-0 flex-1 overflow-auto"><div className="max-w-3xl">{detail}</div></div>;
  return (
    <div className="flex min-h-0 flex-1">
      <MemberList catalog={catalog} modelCode={modelCode} entityCode={entityCode}
        selectedCode={isNew ? undefined : code} updated={updated} reloadToken={reloadToken}
        onChangedCount={setGridCount} discardToken={discardToken} />
      <Dialog open={pending !== null && !dirty && gridDirty} onClose={() => setPending(null)} title="Discard unsaved grid changes?"
        footer={<>
          <Button variant="ghost" onClick={() => setPending(null)}>Keep editing</Button>
          <Button onClick={() => { setDiscardToken((n) => n + 1); leave(); }}>Discard</Button>
        </>}>
        <p>{gridCount === 1 ? '1 row has changes' : `${gridCount} rows have changes`} that are not saved.</p>
      </Dialog>
      {detail && <aside aria-label="Member" className="w-[560px] shrink-0 overflow-y-auto border-l border-border">{detail}</aside>}
    </div>
  );
}
