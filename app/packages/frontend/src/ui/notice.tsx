import type { ReactNode } from 'react';
import type { FieldError } from '@rayfin-app/shared';
import { cn } from '@/lib/utils';

/** Inline message bar. Warning and danger interrupt screen readers; info is polite. */
export function Notice({ tone, children, actions, className }: { tone: 'info' | 'warning' | 'danger'; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div
      role={tone === 'info' ? 'status' : 'alert'}
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius)] border px-3 py-2 text-130',
        tone === 'info' && 'border-border bg-muted text-foreground',
        tone === 'warning' && 'border-status-draft/50 bg-status-draft/8 text-foreground',
        tone === 'danger' && 'border-destructive/50 bg-destructive/5 text-foreground',
        className,
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

/** Messages that no field on the form owns (or thrown errors), shown once at the form's foot. */
export function FormErrors({ errors }: { errors: FieldError[] }) {
  if (!errors.length) return null;
  return <Notice tone="danger">{errors.map((e, i) => <p key={i}>{e.message}</p>)}</Notice>;
}
