import { useEffect, useState } from 'react';
import type { CatalogDto, MemberRow } from '@rayfin-app/shared';
import { Button, Dialog, useMediaQuery } from '@/ui';
import { MemberDetail } from './MemberDetail';
import { MemberList } from './MemberList';
import { formatRoute, parseRoute, setNavigationGuard } from './route';

export const SPLIT_QUERY = '(min-width: 1280px)';

/**
 * One entity's members. Wide screens keep the grid beside the open member; narrow screens show one or
 * the other, hiding the grid rather than unmounting it. Either way its search, filter, sort, loaded pages
 * and unsaved edits survive moving between members.
 * While the detail or the grid has unsaved edits, navigation is held; the detail asks to save or
 * discard, the grid asks here.
 */
export function EntityWorkspace({ catalog, modelCode, entityCode, code, isNew, request }: {
  catalog: CatalogDto; modelCode: string; entityCode: string; code?: string; isNew: boolean;
  /** With isNew: an open create request to edit. */
  request?: string;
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

  /** The grid stays mounted when only the open member (or none) changes. */
  const keepsList = (h: string) => {
    const r = parseRoute(h);
    return (r.view === 'member' || r.view === 'newMember' || r.view === 'entity') && r.model === modelCode && r.entity === entityCode;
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
  }, [dirty, gridDirty, modelCode, entityCode, routeKey]); // eslint-disable-line react-hooks/exhaustive-deps -- keepsList only reads these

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
      catalog={catalog} modelCode={modelCode} entityCode={entityCode} code={isNew ? undefined : code} request={isNew ? request : undefined}
      showBack={!wide}
      onDirtyChange={setDirty}
      heldNavigation={pending !== null}
      onDiscard={proceed}
      onSaved={(m) => { setUpdated(m); if (pending) proceed(); }}
      onCreated={() => { setNavigationGuard(null); setDirty(false); setPending(null); setReloadToken((n) => n + 1); }}
    />
  );

  const narrowDetail = !!detail && !wide;
  return (
    <div className="flex min-h-0 flex-1">
      {/* Hidden, not unmounted, behind a narrow-screen detail: unsaved grid edits and their guard must survive. */}
      <div hidden={narrowDetail} className="flex min-h-0 min-w-0 flex-1">
        <MemberList catalog={catalog} modelCode={modelCode} entityCode={entityCode}
          selectedCode={isNew ? undefined : code} updated={updated} reloadToken={reloadToken}
          onChangedCount={setGridCount} discardToken={discardToken} />
      </div>
      <Dialog open={pending !== null && !dirty && gridDirty} onClose={() => setPending(null)} title="Discard unsaved grid changes?"
        footer={<>
          <Button variant="ghost" onClick={() => setPending(null)}>Keep editing</Button>
          <Button variant="danger" onClick={() => { setDiscardToken((n) => n + 1); leave(); }}>Discard</Button>
        </>}>
        <p>{gridCount === 1 ? '1 row has changes' : `${gridCount} rows have changes`} that are not saved.</p>
      </Dialog>
      {narrowDetail && <div className="min-h-0 flex-1 overflow-auto"><div className="max-w-3xl">{detail}</div></div>}
      {detail && wide && (
        <aside aria-label="Member" className="w-[560px] shrink-0 overflow-y-auto border-l border-border"
          // Escape closes the side detail, through the navigation guard; dialogs, popovers and inline confirms keep their own Escape.
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as Element).closest('dialog, [popover], [role="combobox"]')) {
              window.location.hash = formatRoute({ view: 'entity', model: modelCode, entity: entityCode });
            }
          }}>
          {detail}
        </aside>
      )}
    </div>
  );
}
