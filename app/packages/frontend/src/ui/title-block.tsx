import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const SPAN = { 1: 'col-span-1', 2: 'col-span-2', 3: 'col-span-3' } as const;

/** The member's key facts as a ruled grid of label/value cells, like a drawing's title block. */
export function TitleBlock({ cells, label, className }: { cells: { label: string; value: ReactNode; span?: 1 | 2 | 3 }[]; label?: string; className?: string }) {
  return (
    // Cells draw their own top and left rules; the negative margins hide the outer ones.
    <div className={cn('overflow-hidden border-y border-border', className)}>
      <dl aria-label={label} className="-mt-px -ml-px grid grid-cols-3">
        {cells.map((c) => (
          <div key={c.label} className={cn('min-w-0 border-t border-l border-border px-3.5 py-2', SPAN[c.span ?? 1])}>
            <dt className="text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground">{c.label}</dt>
            <dd className="tabular break-words text-300 font-semibold">{c.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
