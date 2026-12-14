// E4b: failed calls found in telemetry (by the ops CLI) notify the global administrators once each.
import sql from 'mssql';
import type { AlertFailure } from '@rayfin-app/shared';
import type { NotifyMessage } from './notify.js';

/** One message per administrator: how many calls failed and in which Functions. Never the error text, which may hold values. */
export function alertMessages(fs: Pick<AlertFailure, 'ref' | 'functionName'>[], admins: string[], appUrl: string, at: Date): NotifyMessage[] {
  const names = [...new Set(fs.map((f) => f.functionName))].sort().join(', ');
  const subject = `${fs.length} failed call${fs.length === 1 ? '' : 's'} in Fabric MDM: ${names}`;
  return admins.map((to) => ({
    id: `alert:${fs[0].ref}:${to}`, audience: 'person', to, kind: 'alert.raised', requestId: null,
    modelCode: null, modelName: null, entityCode: null, entityName: null, memberCode: null,
    actor: 'Fabric MDM', subject, link: appUrl, occurredAt: at.toISOString(),
  }));
}

/** Records failures not seen before and notifies about them. Recorded only after the send succeeded, so a failed send is retried by the next check. */
export async function raiseAlerts(
  db: sql.ConnectionPool, failures: AlertFailure[], opts: { send?: (ms: NotifyMessage[]) => Promise<void>; appUrl: string },
): Promise<{ received: number; new: number; notified: number }> {
  await db.request().query('DELETE FROM mdm.Alert WHERE raisedAt < DATEADD(day, -7, SYSUTCDATETIME())');
  const unique = [...new Map(failures.map((f) => [f.ref, f])).values()];
  let fresh: AlertFailure[] = [];
  if (unique.length) {
    const rq = db.request();
    unique.forEach((f, i) => rq.input(`r${i}`, sql.NVarChar(64), f.ref));
    const known = new Set((await rq.query<{ ref: string }>(`SELECT ref FROM mdm.Alert WHERE ref IN (${unique.map((_, i) => `@r${i}`).join()})`))
      .recordset.map((x) => x.ref));
    fresh = unique.filter((f) => !known.has(f.ref));
  }
  if (!fresh.length) return { received: failures.length, new: 0, notified: 0 };
  let notified = 0;
  if (opts.send) {
    const admins = (await db.request().query<{ e: string }>(`SELECT DISTINCT LOWER(userEmail) AS e FROM mdm.RoleAssignment
      WHERE role = 'administrator' AND modelCode IS NULL ORDER BY e`)).recordset.map((x) => x.e);
    const ms = alertMessages(fresh, admins, opts.appUrl, new Date());
    if (ms.length) await opts.send(ms);
    notified = ms.length;
  }
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    for (const f of fresh) {
      await tx.request().input('r', sql.NVarChar(64), f.ref).input('f', sql.NVarChar(128), f.functionName).input('a', sql.DateTime2(3), new Date(f.at))
        .query('INSERT INTO mdm.Alert (ref, functionName, occurredAt) VALUES (@r, @f, @a)');
    }
    await tx.commit();
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
  return { received: failures.length, new: fresh.length, notified };
}
