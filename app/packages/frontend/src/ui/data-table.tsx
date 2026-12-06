import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Small static ruled table (catalog designer lists). For member data use the AG Grid. */
export function DataTable({ columns, rows, caption, className }: {
  columns: { key: string; header: string; align?: 'right' }[]; rows: Record<string, ReactNode>[]; caption?: string; className?: string;
}) {
  return (
    <table className={cn('tabular w-full border-collapse text-130', className)}>
      {caption && <caption className="sr-only">{caption}</caption>}
      <thead>
        <tr className="border-b border-border bg-muted">
          {columns.map((c) => (
            <th key={c.key} scope="col" className={cn('px-3 py-2 text-110 font-semibold uppercase tracking-[0.06em] text-muted-foreground', c.align === 'right' ? 'text-right' : 'text-left')}>{c.header}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="border-b border-border/70 last:border-0">
            {columns.map((c) => <td key={c.key} className={cn('px-3 py-1.5', c.align === 'right' && 'text-right')}>{r[c.key]}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
