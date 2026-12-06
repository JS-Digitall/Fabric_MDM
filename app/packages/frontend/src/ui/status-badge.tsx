import type { MemberStatus } from '@rayfin-app/shared';
import { cn } from '@/lib/utils';

const TONE: Record<MemberStatus, string> = {
  draft: 'text-status-draft', active: 'text-status-active', inactive: 'text-status-inactive',
  blocked: 'text-status-blocked', retired: 'text-status-retired',
};
const LABEL: Record<MemberStatus, string> = { draft: 'Draft', active: 'Active', inactive: 'Inactive', blocked: 'Blocked', retired: 'Retired' };

/** Member status as dot plus word: colour is never the only signal. */
export function StatusBadge({ status, className }: { status: MemberStatus; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 font-semibold', TONE[status], className)}>
      <span aria-hidden className="size-[7px] rounded-full bg-current" />
      {LABEL[status]}
    </span>
  );
}
