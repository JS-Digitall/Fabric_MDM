import { useEffect, useState, type ReactNode } from 'react';
import { Button } from './button';

/** Shows its label only after 200 ms, so fast loads (stepping through members) do not flash. */
export function LoadingState({ label }: { label: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => { const t = setTimeout(() => setShown(true), 200); return () => clearTimeout(t); }, []);
  return <p aria-live="polite" className="text-130 text-muted-foreground">{shown ? label : ''}</p>;
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-6">
      <p className="text-300 font-semibold">{title}</p>
      {children && <div className="text-130 text-muted-foreground">{children}</div>}
    </div>
  );
}

export function ErrorState({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex max-w-xl flex-col items-start gap-2 rounded-[var(--radius)] border border-destructive/50 bg-destructive/5 p-4">
      <p className="text-130 font-semibold">{title}</p>
      <p className="text-130 text-muted-foreground">{message}</p>
      {onRetry && <Button variant="secondary" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

/** Screen or section title row: title, quiet meta, actions at the right. */
export function PageHeader({ title, meta, actions, level = 2 }: { title: string; meta?: ReactNode; actions?: ReactNode; level?: 2 | 3 }) {
  const H = level === 2 ? 'h2' : 'h3';
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <H className="text-400 font-semibold">{title}</H>
      {meta && <div className="text-200 text-muted-foreground">{meta}</div>}
      {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
    </div>
  );
}
