import type { AccessGrant, Role } from '@rayfin-app/shared';
import { Button, Popover } from '@/ui';

const ROLE_LABEL: Record<Role, string> = {
  administrator: 'Administrator', steward: 'Steward', requestor: 'Requestor', approver: 'Approver', readonly: 'Read-only',
};

/** The caller's own role assignments, from the catalog: role, where, and which rows. */
export function MyAccess({ assignments }: { assignments: AccessGrant[] }) {
  return (
    <Popover label="My access" trigger={(p) => <Button variant="ghost" size="sm" {...p}>My access</Button>}>
      {assignments.length === 0 ? <p className="text-muted-foreground">No access assigned yet.</p> : (
        <ul className="flex flex-col divide-y divide-border">
          {assignments.map((a) => (
            <li key={a.id} className="flex flex-col py-1.5 first:pt-0 last:pb-0">
              <span className="font-semibold">{ROLE_LABEL[a.role]}</span>
              <span className="font-monospace text-200">{a.entityCode ? `${a.modelCode}.${a.entityCode}` : a.modelCode ?? 'All models'}</span>
              <span className="text-200 text-muted-foreground">{a.scopes.filter((s) => s !== null).join(', ') || 'all rows'}</span>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}
