import { useEffect, useState } from 'react';
import { mdm } from '@/lib/mdm';
import { FormErrors } from '@/ui';
import { useAction } from '../form';

/** E7: whether change requests in this model are sent by email and to the model's Teams channel. */
export function NotificationsToggle({ modelCode }: { modelCode: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const { busy, run, otherErrors } = useAction();
  useEffect(() => {
    let live = true;
    void mdm('getNotifications', { modelCode }).then((r) => { if (live && r.ok) setEnabled(r.value.enabled); }, () => undefined);
    return () => { live = false; };
  }, [modelCode]);
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-130">
        <input type="checkbox" checked={enabled ?? false} disabled={enabled === null || busy}
          onChange={(e) => { const next = e.target.checked; void run(() => mdm('setNotifications', { modelCode, enabled: next }), (v) => setEnabled(v.enabled)); }} />
        Notify approvers and requesters by email and Teams
      </label>
      <FormErrors errors={otherErrors([])} />
    </div>
  );
}
